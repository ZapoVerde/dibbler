/**
 * @file orchestrator/src/io/githubRepoWrites.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — GitHub branch, file, release, workflow, and repository mutations
 * @description
 * The repository half of the write surface. The shape is deliberately conservative: one file per
 * contents-API commit (a multi-file commit needs the git tree API and is a different operation),
 * text only, capped at 1 MB. Update/delete resolve the current blob sha when the caller omits one,
 * so the model does not have to read a file just to learn its sha; passing an explicit sha still
 * wins, which is the optimistic-concurrency path.
 *
 * `updateRepo` sends topics through their own `PUT /topics` endpoint because GitHub silently
 * ignores a `topics` field in the repository PATCH — a successful-looking update that changed
 * nothing is worse than an error.
 *
 * Nothing here decides *whether* a write is allowed. The per-user switch is checked by the plugin
 * before this client is built, and GitHub's own permissions, branch protection, and default-branch
 * rules remain the final authority.
 *
 * @api-declaration
 * createGithubRepoWriteMethods(api) -> the branch/file/release/workflow/repo subset of
 *   GithubWriteClient
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls via the injected request seam)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { GithubRepoSummary } from './github.js';
import type {
  CreateOrUpdateFileInput,
  CreateReleaseInput,
  CreateRepoInput,
  DeleteFileInput,
  DispatchWorkflowInput,
  GithubBranchRef,
  GithubFileCommitResult,
  GithubReleaseSummary,
  GithubRepoWriteClient,
  GithubWriteApi,
  UpdateRepoInput,
} from './githubWriteTypes.js';

const MAX_FILE_BYTES = 1_000_000;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const OWNER_PATTERN = /^[A-Za-z0-9_.-]+$/;

interface RawRepo {
  full_name: string;
  private: boolean;
  description: string | null;
  default_branch: string;
  html_url: string;
  updated_at: string;
  language: string | null;
}

interface RawRef {
  ref: string;
  object: { sha: string };
}

interface RawCommitSha {
  sha: string;
}

interface RawFileContent {
  path: string;
  sha: string;
  html_url: string | null;
}

interface RawFileCommit {
  content: RawFileContent | null;
  commit: { sha: string };
}

interface RawRelease {
  id: number;
  tag_name: string;
  name: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
}

function assertRepo(repo: string): void {
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`repo must look like "owner/name" (got "${repo}")`);
  }
}

function assertBranchName(name: string): void {
  if (
    !name.trim() ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.includes('..') ||
    name.includes('@{') ||
    /[\s~^:?*[\\]/.test(name)
  ) {
    throw new Error(`branch name is invalid: "${name}"`);
  }
}

function assertFilePath(path: string): void {
  if (!path.trim()) throw new Error('path must be non-empty');
  if (path.startsWith('/')) throw new Error('path must be relative to the repository root');
}

function encodePath(path: string): string {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function encodeBranch(branch: string): string {
  return branch.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function mapRepo(raw: RawRepo): GithubRepoSummary {
  return {
    fullName: raw.full_name,
    private: raw.private,
    description: raw.description,
    defaultBranch: raw.default_branch,
    htmlUrl: raw.html_url,
    updatedAt: raw.updated_at,
    language: raw.language,
  };
}

export function createGithubRepoWriteMethods(api: GithubWriteApi): GithubRepoWriteClient {
  const { request } = api;

  async function createBranch(
    repo: string,
    name: string,
    from?: string,
  ): Promise<GithubBranchRef> {
    assertRepo(repo);
    assertBranchName(name);
    const base = from?.trim() || (await request<RawRepo>('GET', `/repos/${repo}`)).default_branch;
    const commit = await request<RawCommitSha>('GET', `/repos/${repo}/commits/${encodeBranch(base)}`);
    const created = await request<RawRef>('POST', `/repos/${repo}/git/refs`, {
      body: { ref: `refs/heads/${name}`, sha: commit.sha },
    });
    return { ref: created.ref, sha: created.object.sha };
  }

  async function createOrUpdateFile(
    repo: string,
    input: CreateOrUpdateFileInput,
  ): Promise<GithubFileCommitResult> {
    assertRepo(repo);
    assertFilePath(input.path);
    if (!input.message.trim()) throw new Error('commit message must be non-empty');
    if (Buffer.byteLength(input.content, 'utf8') > MAX_FILE_BYTES) {
      throw new Error(`file content is larger than the ${MAX_FILE_BYTES}-byte write cap`);
    }
    const sha = input.sha ?? (await api.getContentSha(repo, input.path, input.branch));
    const raw = await request<RawFileCommit>('PUT', `/repos/${repo}/contents/${encodePath(input.path)}`, {
      body: {
        message: input.message,
        content: Buffer.from(input.content, 'utf8').toString('base64'),
        branch: input.branch,
        sha,
      },
    });
    return {
      path: raw.content?.path ?? input.path,
      commitSha: raw.commit.sha,
      contentSha: raw.content?.sha ?? null,
      htmlUrl: raw.content?.html_url ?? null,
    };
  }

  async function deleteFile(
    repo: string,
    input: DeleteFileInput,
  ): Promise<GithubFileCommitResult> {
    assertRepo(repo);
    assertFilePath(input.path);
    if (!input.message.trim()) throw new Error('commit message must be non-empty');
    const sha = input.sha ?? (await api.getContentSha(repo, input.path, input.branch));
    if (!sha) {
      throw new Error(`${input.path} does not exist on that ref, so there is nothing to delete`);
    }
    const raw = await request<RawFileCommit>('DELETE', `/repos/${repo}/contents/${encodePath(input.path)}`, {
      body: { message: input.message, sha, branch: input.branch },
    });
    return {
      path: input.path,
      commitSha: raw.commit.sha,
      contentSha: null,
      htmlUrl: null,
    };
  }

  return {
    createBranch,

    async deleteBranch(repo: string, name: string): Promise<void> {
      assertRepo(repo);
      assertBranchName(name);
      await request<void>('DELETE', `/repos/${repo}/git/refs/heads/${encodeBranch(name)}`);
    },

    createOrUpdateFile,
    deleteFile,

    async createRelease(
      repo: string,
      input: CreateReleaseInput,
    ): Promise<GithubReleaseSummary> {
      assertRepo(repo);
      if (!input.tag_name.trim()) throw new Error('tag_name must be non-empty');
      const raw = await request<RawRelease>('POST', `/repos/${repo}/releases`, { body: input });
      return {
        id: raw.id,
        tagName: raw.tag_name,
        name: raw.name,
        htmlUrl: raw.html_url,
        draft: raw.draft,
        prerelease: raw.prerelease,
        createdAt: raw.created_at,
      };
    },

    async dispatchWorkflow(
      repo: string,
      workflowId: string,
      input: DispatchWorkflowInput,
    ): Promise<void> {
      assertRepo(repo);
      if (!workflowId.trim()) throw new Error('workflow_id must be non-empty');
      if (!input.ref.trim()) throw new Error('ref must be non-empty');
      await request<void>(
        'POST',
        `/repos/${repo}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
        { body: input },
      );
    },

    async createRepo(input: CreateRepoInput): Promise<GithubRepoSummary> {
      if (!input.name.trim()) throw new Error('repository name must be non-empty');
      if (input.org !== undefined && !OWNER_PATTERN.test(input.org)) {
        throw new Error(`org must look like a GitHub owner name (got "${input.org}")`);
      }
      const path = input.org ? `/orgs/${input.org}/repos` : '/user/repos';
      const raw = await request<RawRepo>('POST', path, {
        body: {
          name: input.name,
          description: input.description,
          private: input.private,
          auto_init: input.auto_init,
        },
      });
      return mapRepo(raw);
    },

    async updateRepo(repo: string, input: UpdateRepoInput): Promise<GithubRepoSummary> {
      assertRepo(repo);
      // GitHub replaces topics through their own endpoint; sending `topics` in the repo PATCH is
      // silently ignored, which would look like a successful update that changed nothing.
      const { topics, ...fields } = input;
      const raw = await request<RawRepo>('PATCH', `/repos/${repo}`, { body: fields });
      if (topics !== undefined) {
        await request<unknown>('PUT', `/repos/${repo}/topics`, { body: { names: topics } });
      }
      return mapRepo(raw);
    },

    async deleteRepo(repo: string): Promise<void> {
      assertRepo(repo);
      await request<void>('DELETE', `/repos/${repo}`);
    },
  };
}
