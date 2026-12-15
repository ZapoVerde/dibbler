/**
 * @file orchestrator/src/io/github/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — GitHub's wire shapes and the validation/mapping rules on them
 * @description
 * The translation layer between GitHub's snake_case JSON and the camelCase summaries the rest of
 * the orchestrator consumes, moved verbatim out of io/github.ts when that file outgrew the §10
 * budget. Nothing here fetches: the raw interfaces describe what the REST payloads look like and
 * the mappers turn them into public types, so read.ts can stay a thin wrapper over the transport.
 *
 * The guards are the connector's only input validation. assertRepo rejects anything that is not
 * `owner/name` before a value reaches a URL path, and assertPositiveNumber keeps an issue/PR
 * number from being interpolated as a fractional or negative id. `clampLimit` enforces the
 * documented per-page ceiling: GitHub caps search/list page size at 100, but callers are held to
 * MAX_PER_PAGE (50) so one chatty tool call cannot fan out into a huge response.
 *
 * encodePath encodes each segment individually so spaces/# in a real filename reach GitHub intact,
 * while the slashes that delimit directories stay literal.
 *
 * @api-declaration
 * RawUser, RawRepo, RawIssue, RawComment, RawCommit, RawContent — the REST payload shapes
 * clampLimit(limit?) -> number — 1..MAX_PER_PAGE, defaulting to 20
 * assertRepo(repo) — throws unless `owner/name`; assertPositiveNumber(n, label) — throws unless a
 *   positive integer
 * mapRepo / mapIssue / mapComment — raw payload in, public summary out
 * encodePath(path) — per-segment URL encoding that preserves `/`
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO; input in, derived output out)
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  GithubIssueComment,
  GithubIssueSummary,
  GithubRepoSummary,
} from './types.js';

const MAX_PER_PAGE = 50;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface RawUser {
  login: string;
  name?: string | null;
  html_url: string;
}

export interface RawRepo {
  full_name: string;
  private: boolean;
  description: string | null;
  default_branch: string;
  html_url: string;
  updated_at: string;
  language: string | null;
}

export interface RawIssue {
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

export interface RawComment {
  body: string | null;
  created_at: string;
  user: { login: string } | null;
}

export interface RawCommit {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author: { name: string; date: string } | null;
  };
  author: { login: string } | null;
}

export interface RawContent {
  type: string;
  path: string;
  sha: string;
  html_url: string | null;
  size: number;
  encoding?: string;
  content?: string;
  truncated?: boolean;
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 20;
  return Math.max(1, Math.min(MAX_PER_PAGE, Math.floor(limit)));
}

export function assertRepo(repo: string): void {
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`repo must look like "owner/name" (got "${repo}")`);
  }
}

export function assertPositiveNumber(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer (got ${value})`);
  }
}

export function mapRepo(raw: RawRepo): GithubRepoSummary {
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

export function mapIssue(raw: RawIssue): GithubIssueSummary {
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
  };
}

export function mapComment(raw: RawComment): GithubIssueComment {
  return { author: raw.user?.login ?? null, body: raw.body, createdAt: raw.created_at };
}

export function encodePath(path: string): string {
  // Encode each segment individually so spaces/# in a real filename reach GitHub intact, while
  // the slashes that delimit directories stay literal.
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}
