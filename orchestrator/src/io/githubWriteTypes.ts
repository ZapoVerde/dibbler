/**
 * @file orchestrator/src/io/githubWriteTypes.ts
 * @stamp 2026-11-05
 * @architectural-role Pure Function — the GitHub write surface's types
 * @description
 * The shared vocabulary between io/github.ts (which returns the composed client), io/githubIssueWrites.ts,
 * and io/githubRepoWrites.ts. Split out so the two implementation modules can compose one client
 * without either owning the other's types, and so `GithubWriteClient` remains the single place a
 * caller sees what writes exist. No runtime code lives here; these are erased at build time.
 *
 * @api-declaration
 * GithubWriteClient — the complete write surface, composed by io/githubWrites.ts
 * GithubWriteApi — the transport seam the implementation modules receive
 * input/result interfaces for issues, pull requests, branches, files, releases, workflows, repos
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  GithubIssueComment,
  GithubIssueDetail,
  GithubRepoSummary,
  GithubRequest,
} from './github.js';

export interface GithubPullRequestSummary {
  number: number;
  title: string;
  state: string;
  htmlUrl: string;
  author: string | null;
  head: string;
  base: string;
  draft: boolean;
  merged: boolean;
}

export interface GithubMergeResult {
  merged: boolean;
  message: string;
  sha: string | null;
}

export interface GithubReviewResult {
  id: number;
  state: string;
  htmlUrl: string;
}

export interface GithubBranchRef {
  ref: string;
  sha: string;
}

export interface GithubFileCommitResult {
  path: string;
  commitSha: string;
  contentSha: string | null;
  htmlUrl: string | null;
}

export interface GithubReleaseSummary {
  id: number;
  tagName: string;
  name: string | null;
  htmlUrl: string;
  draft: boolean;
  prerelease: boolean;
  createdAt: string;
}

export interface GithubCommentResult extends GithubIssueComment {
  htmlUrl: string;
}

export interface CreateIssueInput {
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  milestone?: number;
}

export interface UpdateIssueInput {
  title?: string;
  body?: string;
  state?: 'open' | 'closed';
  state_reason?: 'completed' | 'not_planned' | 'reopened';
  labels?: string[];
  assignees?: string[];
  milestone?: number | null;
}

export interface CreatePullRequestInput {
  title: string;
  head: string;
  base: string;
  body?: string;
  draft?: boolean;
}

export interface UpdatePullRequestInput {
  title?: string;
  body?: string;
  state?: 'open' | 'closed';
  base?: string;
}

export interface MergePullRequestInput {
  merge_method?: 'merge' | 'squash' | 'rebase';
  commit_title?: string;
  commit_message?: string;
  sha?: string;
}

export interface SubmitPullRequestReviewInput {
  body?: string;
  event?: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
  commit_id?: string;
}

export interface CreateOrUpdateFileInput {
  path: string;
  content: string;
  message: string;
  branch?: string;
  sha?: string;
}

export interface DeleteFileInput {
  path: string;
  message: string;
  branch?: string;
  sha?: string;
}

export interface CreateReleaseInput {
  tag_name: string;
  target_commitish?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  generate_release_notes?: boolean;
}

export interface DispatchWorkflowInput {
  ref: string;
  inputs?: Record<string, string>;
}

export interface CreateRepoInput {
  name: string;
  description?: string;
  private?: boolean;
  auto_init?: boolean;
  org?: string;
}

export interface UpdateRepoInput {
  description?: string;
  private?: boolean;
  archived?: boolean;
  default_branch?: string;
  homepage?: string;
  topics?: string[];
}

export interface GithubWriteClient {
  createIssue(repo: string, input: CreateIssueInput): Promise<GithubIssueDetail>;
  updateIssue(repo: string, number: number, input: UpdateIssueInput): Promise<GithubIssueDetail>;
  addIssueComment(repo: string, number: number, body: string): Promise<GithubCommentResult>;
  createPullRequest(repo: string, input: CreatePullRequestInput): Promise<GithubPullRequestSummary>;
  updatePullRequest(
    repo: string,
    number: number,
    input: UpdatePullRequestInput,
  ): Promise<GithubPullRequestSummary>;
  mergePullRequest(
    repo: string,
    number: number,
    input: MergePullRequestInput,
  ): Promise<GithubMergeResult>;
  submitPullRequestReview(
    repo: string,
    number: number,
    input: SubmitPullRequestReviewInput,
  ): Promise<GithubReviewResult>;
  createBranch(repo: string, name: string, from?: string): Promise<GithubBranchRef>;
  deleteBranch(repo: string, name: string): Promise<void>;
  createOrUpdateFile(repo: string, input: CreateOrUpdateFileInput): Promise<GithubFileCommitResult>;
  deleteFile(repo: string, input: DeleteFileInput): Promise<GithubFileCommitResult>;
  createRelease(repo: string, input: CreateReleaseInput): Promise<GithubReleaseSummary>;
  dispatchWorkflow(repo: string, workflowId: string, input: DispatchWorkflowInput): Promise<void>;
  createRepo(input: CreateRepoInput): Promise<GithubRepoSummary>;
  updateRepo(repo: string, input: UpdateRepoInput): Promise<GithubRepoSummary>;
  deleteRepo(repo: string): Promise<void>;
}

export interface GithubWriteApi {
  request: GithubRequest;
  getContentSha(repo: string, path: string, ref?: string): Promise<string | undefined>;
}

/** The issue/PR half of the write surface, composed with the repository half by
 *  io/githubWrites.ts. */
export type GithubIssueWriteClient = Pick<
  GithubWriteClient,
  | 'createIssue'
  | 'updateIssue'
  | 'addIssueComment'
  | 'createPullRequest'
  | 'updatePullRequest'
  | 'mergePullRequest'
  | 'submitPullRequestReview'
>;

/** The branch/file/release/workflow/repository half of the write surface. */
export type GithubRepoWriteClient = Pick<
  GithubWriteClient,
  | 'createBranch'
  | 'deleteBranch'
  | 'createOrUpdateFile'
  | 'deleteFile'
  | 'createRelease'
  | 'dispatchWorkflow'
  | 'createRepo'
  | 'updateRepo'
  | 'deleteRepo'
>;
