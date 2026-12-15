/**
 * @file orchestrator/src/io/github/write.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the GitHub write entry point
 * @description
 * The write half's composition seam, moved verbatim out of io/github.ts when that file outgrew
 * the §10 budget. The operations themselves live in io/githubIssueWrites.ts and
 * io/githubRepoWrites.ts behind io/githubWrites.ts; this module supplies what they cannot build
 * for themselves — the shared `request` transport and `getContentSha`.
 *
 * getContentSha is a GET, but it exists only for the writes: createOrUpdateFile and deleteFile
 * need the current blob sha to update or remove a file, and treat a 404 as "the file does not
 * exist yet" rather than an error. It therefore belongs with the write surface, not with the
 * reads a caller can name.
 *
 * No write is retried. The request seam sends every non-GET exactly once, because a retried POST
 * can create the same issue, comment, branch, or release twice when the first request reached
 * GitHub and only its response was lost (docs/spec.md §6.12).
 *
 * @api-declaration
 * createGithubWriteClient(request) -> GithubWriteClient — every method documented in
 *   io/githubWrites.ts, with the same input shapes and REST paths as before the split.
 *   .createIssue / .updateIssue / .addIssueComment
 *   .createPullRequest / .updatePullRequest / .mergePullRequest / .submitPullRequestReview
 *   .createBranch / .deleteBranch
 *   .createOrUpdateFile / .deleteFile
 *   .createRelease / .dispatchWorkflow
 *   .createRepo / .updateRepo / .deleteRepo
 *
 * @contract
 *   assertions:
 *     purity:          impure (the composed methods call GitHub)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import { createGithubWriteMethods } from '../githubWrites.js';
import type { GithubWriteClient } from '../githubWriteTypes.js';
import { assertRepo, encodePath } from './model.js';
import type { RawContent } from './model.js';
import { GithubApiError } from './types.js';
import type { GithubRequest } from './types.js';

export function createGithubWriteClient(request: GithubRequest): GithubWriteClient {
  async function getContentSha(repo: string, path: string, ref?: string): Promise<string | undefined> {
    assertRepo(repo);
    if (!path.trim()) throw new Error('path must be non-empty');
    try {
      const raw = await request<RawContent>('GET', `/repos/${repo}/contents/${encodePath(path)}`, {
        params: { ref },
      });
      return raw.type === 'file' ? raw.sha : undefined;
    } catch (err) {
      if (err instanceof GithubApiError && err.status === 404) return undefined;
      throw err;
    }
  }

  return createGithubWriteMethods({ request, getContentSha });
}
