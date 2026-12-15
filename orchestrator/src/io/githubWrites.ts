/**
 * @file orchestrator/src/io/githubWrites.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — composes the GitHub write surface
 * @description
 * The write half of the connector (docs/spec.md §6.12), composed from io/githubIssueWrites.ts
 * (issues, comments, pull requests) and io/githubRepoWrites.ts (branches, files, releases,
 * workflows, repositories). The split follows the two domains' fault line: neither file has to
 * carry the other's raw response shapes, and each stays small enough to read in one pass.
 *
 * This module owns only the composition and the one invariant that applies to every write: all
 * of them go through the single `request` seam in io/github.ts, which uses plain fetch for
 * mutations rather than fetchWithRetry. A retried GET is harmless; a retried POST can create the
 * same issue or comment twice when the first request reached GitHub and only its response was
 * lost. That transport choice is why `createGithubWriteMethods` takes no retry policy of its own.
 *
 * `GithubWriteClient` is re-exported here because io/github.ts imports this module as the client's
 * single write entry point.
 *
 * @api-declaration
 * createGithubWriteMethods(api) -> GithubWriteClient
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

import { createGithubIssueWriteMethods } from './githubIssueWrites.js';
import { createGithubRepoWriteMethods } from './githubRepoWrites.js';
import type { GithubWriteApi, GithubWriteClient } from './githubWriteTypes.js';

export type { GithubWriteClient } from './githubWriteTypes.js';

export function createGithubWriteMethods(api: GithubWriteApi): GithubWriteClient {
  return {
    ...createGithubIssueWriteMethods(api),
    ...createGithubRepoWriteMethods(api),
  };
}
