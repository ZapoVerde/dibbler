/**
 * @file plugins/github/src/getIssueTool.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — github_get_issue
 * @description
 * Reads one issue or pull request by number, optionally with a bounded page of its comments.
 * Pull requests are issues to GitHub's API, so this works for both; the result's isPullRequest
 * flag tells the model which one it got. Read-only.
 *
 * @api-declaration
 * createGetIssueTool(readToken) — returns the github_get_issue RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { githubClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface GetIssueArgs {
  repo: string;
  number: number;
  include_comments?: boolean;
}

function isGetIssueArgs(value: unknown): value is GetIssueArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.repo !== 'string' || !REPO_PATTERN.test(v.repo)) return false;
  if (typeof v.number !== 'number' || !Number.isInteger(v.number) || v.number <= 0) return false;
  if (v.include_comments !== undefined && typeof v.include_comments !== 'boolean') return false;
  return true;
}

export function createGetIssueTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_get_issue',
      description: 'Read one GitHub issue or pull request by number, optionally with its comments. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'The issue or pull request number.' },
          include_comments: {
            type: 'boolean',
            description: 'Also fetch up to 50 comments (default false).',
          },
        },
        required: ['repo', 'number'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetIssueArgs(args)) {
        throw new Error('github_get_issue requires repo ("owner/name") and a positive integer number');
      }
      const client = await githubClientFor(ctx, readToken);
      const issue = await client.getIssue(args.repo, args.number);
      if (!args.include_comments) return { issue };
      const comments = await client.listIssueComments(args.repo, args.number, 50);
      return { issue: { ...issue, comments } };
    },
  };
}
