/**
 * @file orchestrator/src/io/github/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the GitHub client's public vocabulary
 * @description
 * Every type a caller of the GitHub connector names, moved verbatim out of io/github.ts when that
 * file outgrew the §10 budget. The façade at io/github.ts re-exports all of these, so importers
 * never learned where they moved.
 *
 * `GithubRequest` is the seam the read and write halves share: one method-agnostic call that adds
 * the per-invocation token headers and maps a non-2xx response to GithubApiError. `GithubClient`
 * is the read surface plus the write surface, which is why it extends GithubWriteClient rather
 * than repeating those signatures here.
 *
 * GithubApiError is declared here rather than in the transport because a caller branches on its
 * `status` (the file-update path treats 404 as "create"); the transport only raises it. No
 * runtime behaviour beyond constructing that error value lives in this module.
 *
 * @api-declaration
 * GithubClientConfig, GithubApiError, GithubHttpMethod, GithubRequestOptions, GithubRequest,
 * GithubUser, GithubRepoSummary, GithubIssueSummary, GithubIssueComment, GithubIssueDetail,
 * GithubCommitSummary, GithubFileResult, GithubClient — the same names and signatures the
 * pre-split io/github.ts exported.
 *
 * @contract
 *   assertions:
 *     purity:          pure (declarations plus the error value type; nothing performs IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { GithubWriteClient } from '../githubWriteTypes.js';

export interface GithubClientConfig {
  token: string;
}

export class GithubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GithubApiError';
  }
}

export type GithubHttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface GithubRequestOptions {
  params?: Record<string, string | number | undefined>;
  body?: unknown;
}

export type GithubRequest = <T>(
  method: GithubHttpMethod,
  path: string,
  options?: GithubRequestOptions,
) => Promise<T>;

export interface GithubUser {
  login: string;
  name: string | null;
  htmlUrl: string;
}

export interface GithubRepoSummary {
  fullName: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  htmlUrl: string;
  updatedAt: string;
  language: string | null;
}

export interface GithubIssueSummary {
  number: number;
  title: string;
  state: string;
  isPullRequest: boolean;
  htmlUrl: string;
  author: string | null;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}

export interface GithubIssueComment {
  author: string | null;
  body: string | null;
  createdAt: string;
}

export interface GithubIssueDetail extends GithubIssueSummary {
  body: string | null;
  comments: GithubIssueComment[];
}

export interface GithubCommitSummary {
  sha: string;
  message: string;
  author: string | null;
  date: string | null;
  htmlUrl: string;
}

export interface GithubFileResult {
  path: string;
  ref: string | null;
  htmlUrl: string;
  size: number;
  sha: string;
  truncated: boolean;
  content: string | null;
}

export interface GithubClient extends GithubWriteClient {
  getAuthenticatedUser(): Promise<GithubUser>;
  listRepos(limit?: number): Promise<GithubRepoSummary[]>;
  searchRepos(query: string, limit?: number): Promise<GithubRepoSummary[]>;
  searchIssues(query: string, limit?: number): Promise<GithubIssueSummary[]>;
  getIssue(repo: string, number: number): Promise<GithubIssueDetail>;
  listIssueComments(repo: string, number: number, limit?: number): Promise<GithubIssueComment[]>;
  listCommits(repo: string, options?: { ref?: string; limit?: number }): Promise<GithubCommitSummary[]>;
  getFile(repo: string, path: string, ref?: string): Promise<GithubFileResult>;
}
