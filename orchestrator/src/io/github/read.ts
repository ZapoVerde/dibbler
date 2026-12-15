/**
 * @file orchestrator/src/io/github/read.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the GitHub read operations
 * @description
 * Every GET the connector offers — the authenticated user, repositories, issues and pull
 * requests, comments, commits, and file contents — moved verbatim out of io/github.ts when that
 * file outgrew the §10 budget. Each method validates its arguments with the guards in model.ts,
 * delegates to the shared `request` seam in request.ts (which retries GETs), and maps the raw
 * payload with the helpers in model.ts. No request path, header, or pagination limit changed in
 * the move.
 *
 * File contents are capped at MAX_FILE_BYTES before decoding: a repo can legitimately contain
 * multi-megabyte blobs, and the LLM does not need those. A non-file path is an error rather than
 * an empty result, so the caller is told to list the directory instead.
 *
 * @api-declaration
 * createGithubReadClient(request) -> GithubReadClient (the read half of GithubClient)
 *   .getAuthenticatedUser() -> { login, name, htmlUrl }
 *   .listRepos(limit?) -> GithubRepoSummary[] — updated-desc, clamped per page
 *   .searchRepos(query, limit?) / .searchIssues(query, limit?) — clamped per page
 *   .getIssue(repo, number) -> GithubIssueDetail
 *   .listIssueComments(repo, number, limit?) -> GithubIssueComment[]
 *   .listCommits(repo, { ref?, limit? }) -> GithubCommitSummary[]
 *   .getFile(repo, path, ref?) -> GithubFileResult — content null when truncated or not base64
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls through the request seam)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { GithubWriteClient } from '../githubWriteTypes.js';
import {
  assertPositiveNumber,
  assertRepo,
  clampLimit,
  encodePath,
  mapComment,
  mapIssue,
  mapRepo,
} from './model.js';
import type {
  RawComment,
  RawCommit,
  RawContent,
  RawIssue,
  RawRepo,
  RawUser,
} from './model.js';
import type {
  GithubClient,
  GithubCommitSummary,
  GithubFileResult,
  GithubIssueComment,
  GithubIssueDetail,
  GithubIssueSummary,
  GithubRepoSummary,
  GithubRequest,
  GithubUser,
} from './types.js';

const MAX_FILE_BYTES = 100_000;

/** The read half of GithubClient; the write half comes from githubWriteTypes.ts. */
export type GithubReadClient = Omit<GithubClient, keyof GithubWriteClient>;

export function createGithubReadClient(request: GithubRequest): GithubReadClient {
  async function searchRepos(query: string, limit?: number): Promise<GithubRepoSummary[]> {
    const result = await request<{ items: RawRepo[] }>('GET', '/search/repositories', {
      params: { q: query, per_page: clampLimit(limit) },
    });
    return result.items.map(mapRepo);
  }

  async function searchIssues(query: string, limit?: number): Promise<GithubIssueSummary[]> {
    const result = await request<{ items: RawIssue[] }>('GET', '/search/issues', {
      params: { q: query, per_page: clampLimit(limit) },
    });
    return result.items.map(mapIssue);
  }

  async function getIssue(repo: string, number: number): Promise<GithubIssueDetail> {
    assertRepo(repo);
    assertPositiveNumber(number, 'number');
    const raw = await request<RawIssue>('GET', `/repos/${repo}/issues/${number}`);
    return { ...mapIssue(raw), body: raw.body, comments: [] };
  }

  async function getFile(repo: string, path: string, ref?: string): Promise<GithubFileResult> {
    assertRepo(repo);
    if (!path.trim()) throw new Error('path must be non-empty');
    const raw = await request<RawContent>('GET', `/repos/${repo}/contents/${encodePath(path)}`, {
      params: { ref },
    });
    if (raw.type !== 'file') {
      throw new Error(`${path} is a ${raw.type}, not a file — list the directory instead`);
    }
    const tooLarge = raw.size > MAX_FILE_BYTES;
    const content = !tooLarge && raw.encoding === 'base64' && raw.content
      ? Buffer.from(raw.content, 'base64').toString('utf8')
      : null;
    return {
      path: raw.path,
      ref: ref ?? null,
      htmlUrl: raw.html_url ?? '',
      size: raw.size,
      sha: raw.sha,
      truncated: tooLarge || raw.truncated === true || content === null,
      content,
    };
  }

  return {
    async getAuthenticatedUser(): Promise<GithubUser> {
      const raw = await request<RawUser>('GET', '/user');
      return { login: raw.login, name: raw.name ?? null, htmlUrl: raw.html_url };
    },

    async listRepos(limit?: number): Promise<GithubRepoSummary[]> {
      const result = await request<RawRepo[]>('GET', '/user/repos', {
        params: { sort: 'updated', per_page: clampLimit(limit) },
      });
      return result.map(mapRepo);
    },

    searchRepos,

    async searchIssues(query: string, limit?: number): Promise<GithubIssueSummary[]> {
      return searchIssues(query, limit);
    },

    getIssue,

    async listIssueComments(repo: string, number: number, limit?: number): Promise<GithubIssueComment[]> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      const result = await request<RawComment[]>('GET', `/repos/${repo}/issues/${number}/comments`, {
        params: { per_page: clampLimit(limit) },
      });
      return result.map(mapComment);
    },

    async listCommits(
      repo: string,
      options: { ref?: string; limit?: number } = {},
    ): Promise<GithubCommitSummary[]> {
      assertRepo(repo);
      const result = await request<RawCommit[]>('GET', `/repos/${repo}/commits`, {
        params: { sha: options.ref, per_page: clampLimit(options.limit) },
      });
      return result.map((raw) => ({
        sha: raw.sha,
        message: raw.commit.message,
        author: raw.author?.login ?? raw.commit.author?.name ?? null,
        date: raw.commit.author?.date ?? null,
        htmlUrl: raw.html_url,
      }));
    },

    getFile,
  };
}
