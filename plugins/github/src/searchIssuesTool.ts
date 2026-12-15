/**
 * @file plugins/github/src/searchIssuesTool.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — github_search_issues
 * @description
 * Searches GitHub issues and pull requests with the token's own visibility. `repo` and `state`
 * are conveniences that append GitHub's own qualifiers to the query rather than replacing them,
 * so a caller can still use advanced search syntax inline. Read-only.
 *
 * @api-declaration
 * createSearchIssuesTool(readToken) — returns the github_search_issues RegisteredTool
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

interface SearchIssuesArgs {
  query: string;
  repo?: string;
  state?: 'open' | 'closed' | 'all';
  limit?: number;
}

function isSearchIssuesArgs(value: unknown): value is SearchIssuesArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.query !== 'string' || !v.query.trim()) return false;
  if (v.repo !== undefined && (typeof v.repo !== 'string' || !REPO_PATTERN.test(v.repo))) return false;
  if (v.state !== undefined && v.state !== 'open' && v.state !== 'closed' && v.state !== 'all') return false;
  if (v.limit !== undefined && typeof v.limit !== 'number') return false;
  return true;
}

export function createSearchIssuesTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_search_issues',
      description:
        'Search GitHub issues and pull requests. Supports GitHub search syntax; repo and state are optional conveniences. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search text, e.g. "login crash" or "label:bug".' },
          repo: { type: 'string', description: 'Optional repository filter as "owner/name".' },
          state: {
            type: 'string',
            enum: ['open', 'closed', 'all'],
            description: 'Optional state filter. Defaults to GitHub\'s own ranking.',
          },
          limit: { type: 'number', description: 'Maximum results (1-50). Defaults to 20.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSearchIssuesArgs(args)) {
        throw new Error(
          'github_search_issues requires query (non-empty string); repo must be "owner/name", state one of open|closed|all, limit a number',
        );
      }
      const parts = [args.query.trim()];
      if (args.repo) parts.push(`repo:${args.repo}`);
      if (args.state && args.state !== 'all') parts.push(`state:${args.state}`);

      const client = await githubClientFor(ctx, readToken);
      return { issues: await client.searchIssues(parts.join(' '), args.limit) };
    },
  };
}
