/**
 * @file orchestrator/src/io/githubIssueWrites.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — GitHub issue, comment, and pull-request mutations
 * @description
 * The collaboration half of the write surface: issues, comments, pull requests, merges, and
 * reviews. Each method is one direct REST call through the shared `request` seam, and each
 * returns the mapped response rather than re-reading the object — a second GET after a successful
 * POST is one more way for a real write to look like a failure.
 *
 * Nothing here decides *whether* a write is allowed. The per-user switch is checked by the plugin
 * before this client is built, and GitHub's own permissions and branch protection are the final
 * authority. A 405 from a protected branch is surfaced as GitHub's message, never worked around.
 *
 * @api-declaration
 * createGithubIssueWriteMethods(api) -> the issue/PR subset of GithubWriteClient
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls via the injected request seam)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { GithubIssueDetail } from './github.js';
import type {
  CreateIssueInput,
  CreatePullRequestInput,
  GithubCommentResult,
  GithubIssueWriteClient,
  GithubMergeResult,
  GithubPullRequestSummary,
  GithubReviewResult,
  GithubWriteApi,
  MergePullRequestInput,
  SubmitPullRequestReviewInput,
  UpdateIssueInput,
  UpdatePullRequestInput,
} from './githubWriteTypes.js';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface RawIssue {
  number: number;
  title: string;
  state: string;
  html_url: string;
  body: string | null;
  created_at: string;
  updated_at: string;
  comments: number;
  pull_request?: unknown;
  user: { login: string } | null;
  labels: Array<{ name: string } | string>;
}

interface RawPullRequest {
  number: number;
  title: string;
  state: string;
  html_url: string;
  user: { login: string } | null;
  head: { ref: string };
  base: { ref: string };
  draft?: boolean;
  merged?: boolean;
}

interface RawMerge {
  merged: boolean;
  message: string;
  sha: string;
}

interface RawReview {
  id: number;
  state: string;
  html_url: string;
}

interface RawComment {
  html_url: string;
  body: string | null;
  created_at: string;
  user: { login: string } | null;
}

function assertRepo(repo: string): void {
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`repo must look like "owner/name" (got "${repo}")`);
  }
}

function assertPositiveNumber(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer (got ${value})`);
  }
}

function mapIssueDetail(raw: RawIssue): GithubIssueDetail {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    isPullRequest: raw.pull_request !== undefined,
    htmlUrl: raw.html_url,
    author: raw.user?.login ?? null,
    labels: raw.labels.map((label) => (typeof label === 'string' ? label : label.name)),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    commentCount: raw.comments,
    body: raw.body,
    comments: [],
  };
}

function mapPullRequest(raw: RawPullRequest): GithubPullRequestSummary {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    htmlUrl: raw.html_url,
    author: raw.user?.login ?? null,
    head: raw.head.ref,
    base: raw.base.ref,
    draft: raw.draft ?? false,
    merged: raw.merged ?? false,
  };
}

function mapComment(raw: RawComment): GithubCommentResult {
  return {
    author: raw.user?.login ?? null,
    body: raw.body,
    createdAt: raw.created_at,
    htmlUrl: raw.html_url,
  };
}

export function createGithubIssueWriteMethods(api: GithubWriteApi): GithubIssueWriteClient {
  const { request } = api;

  return {
    async createIssue(repo: string, input: CreateIssueInput): Promise<GithubIssueDetail> {
      assertRepo(repo);
      if (!input.title.trim()) throw new Error('issue title must be non-empty');
      const created = await request<RawIssue>('POST', `/repos/${repo}/issues`, { body: input });
      return mapIssueDetail(created);
    },

    async updateIssue(
      repo: string,
      number: number,
      input: UpdateIssueInput,
    ): Promise<GithubIssueDetail> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      const updated = await request<RawIssue>('PATCH', `/repos/${repo}/issues/${number}`, {
        body: input,
      });
      return mapIssueDetail(updated);
    },

    async addIssueComment(
      repo: string,
      number: number,
      body: string,
    ): Promise<GithubCommentResult> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      if (!body.trim()) throw new Error('comment body must be non-empty');
      const raw = await request<RawComment>('POST', `/repos/${repo}/issues/${number}/comments`, {
        body: { body },
      });
      return mapComment(raw);
    },

    async createPullRequest(
      repo: string,
      input: CreatePullRequestInput,
    ): Promise<GithubPullRequestSummary> {
      assertRepo(repo);
      if (!input.title.trim()) throw new Error('pull request title must be non-empty');
      if (!input.head.trim() || !input.base.trim()) throw new Error('head and base must be non-empty');
      const raw = await request<RawPullRequest>('POST', `/repos/${repo}/pulls`, { body: input });
      return mapPullRequest(raw);
    },

    async updatePullRequest(
      repo: string,
      number: number,
      input: UpdatePullRequestInput,
    ): Promise<GithubPullRequestSummary> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      const raw = await request<RawPullRequest>('PATCH', `/repos/${repo}/pulls/${number}`, {
        body: input,
      });
      return mapPullRequest(raw);
    },

    async mergePullRequest(
      repo: string,
      number: number,
      input: MergePullRequestInput,
    ): Promise<GithubMergeResult> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      const raw = await request<RawMerge>('PUT', `/repos/${repo}/pulls/${number}/merge`, {
        body: input,
      });
      return { merged: raw.merged, message: raw.message, sha: raw.sha ?? null };
    },

    async submitPullRequestReview(
      repo: string,
      number: number,
      input: SubmitPullRequestReviewInput,
    ): Promise<GithubReviewResult> {
      assertRepo(repo);
      assertPositiveNumber(number, 'number');
      if (!input.body?.trim() && !input.event) {
        throw new Error('a review needs a body, an event, or both');
      }
      const raw = await request<RawReview>('POST', `/repos/${repo}/pulls/${number}/reviews`, {
        body: input,
      });
      return { id: raw.id, state: raw.state, htmlUrl: raw.html_url };
    },
  };
}
