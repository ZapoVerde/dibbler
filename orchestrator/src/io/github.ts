/**
 * @file orchestrator/src/io/github.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the GitHub client modules
 * @description
 * The public import boundary for the GitHub connector (docs/spec.md §6.12). Four modules import
 * types from this path and server/githubRoutes.ts builds its client here, so this file stays a
 * façade rather than forcing them to care where the implementation moved. It contains no
 * implementation and must not accumulate any again.
 *
 * The connector was one 451-line IO Wrapper, over the §10 budget. It is now split along the seams
 * its own preamble already implied, one role per module under github/:
 *
 *   types.ts        Pure Function — GithubClientConfig, GithubApiError, GithubHttpMethod,
 *                   GithubRequestOptions, GithubRequest, GithubUser, GithubRepoSummary,
 *                   GithubIssueSummary, GithubIssueComment, GithubIssueDetail,
 *                   GithubCommitSummary, GithubFileResult, GithubClient
 *   model.ts        Pure Function — the raw REST payload shapes plus clampLimit, assertRepo,
 *                   assertPositiveNumber, mapRepo, mapIssue, mapComment, encodePath
 *   request.ts      IO Wrapper — the authenticated transport: token headers, GET retry,
 *                   single-shot mutations, non-2xx -> GithubApiError
 *   read.ts         IO Wrapper — getAuthenticatedUser/listRepos/searchRepos/searchIssues/
 *                   getIssue/listIssueComments/listCommits/getFile
 *   write.ts        IO Wrapper — the write surface's entry point and getContentSha
 *   githubClient.ts Orchestrator — composes read + write into the GithubClient
 *
 * Behaviour is unchanged: same REST paths, same headers including the bearer token, same
 * pagination limits, and the same error handling. The reads that go through fetchWithRetry and
 * the writes that deliberately do not are split accordingly; the retry rationale moved with
 * request.ts.
 *
 * @api-declaration
 * createGithubClient({ token }) -> GithubClient
 * GithubApiError — status + GitHub's message
 * GithubClientConfig, GithubHttpMethod, GithubRequestOptions, GithubRequest, GithubUser,
 * GithubRepoSummary, GithubIssueSummary, GithubIssueComment, GithubIssueDetail,
 * GithubCommitSummary, GithubFileResult, GithubClient — the same names and signatures HEAD
 * exported.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export type {
  GithubClient,
  GithubClientConfig,
  GithubCommitSummary,
  GithubFileResult,
  GithubHttpMethod,
  GithubIssueComment,
  GithubIssueDetail,
  GithubIssueSummary,
  GithubRepoSummary,
  GithubRequest,
  GithubRequestOptions,
  GithubUser,
} from './github/types.js';
export { GithubApiError } from './github/types.js';
export { createGithubClient } from './github/githubClient.js';
