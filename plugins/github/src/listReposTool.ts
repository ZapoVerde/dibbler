/**
 * @file plugins/github/src/listReposTool.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — github_list_repos
 * @description
 * Lists repositories the connected token can see, newest-updated first. An optional `query`
 * switches to GitHub's repository search (useful when the user knows a name but the token has
 * many repos). Read-only; no repo is ever created or modified.
 *
 * @api-declaration
 * createListReposTool(readToken) — returns the github_list_repos RegisteredTool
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

interface ListReposArgs {
  query?: string;
  limit?: number;
}

function isListReposArgs(value: unknown): value is ListReposArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.query !== undefined && typeof v.query !== 'string') return false;
  if (v.limit !== undefined && typeof v.limit !== 'number') return false;
  return true;
}

export function createListReposTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_list_repos',
      description:
        'List the GitHub repositories the connected account can see, or search them by name/description. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Optional search text. Omit to list the most recently updated repositories.',
          },
          limit: { type: 'number', description: 'Maximum results (1-50). Defaults to 20.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isListReposArgs(args)) {
        throw new Error('github_list_repos accepts optional query (string) and limit (number)');
      }
      const client = await githubClientFor(ctx, readToken);
      const query = args.query?.trim();
      const repos = query
        ? await client.searchRepos(query, args.limit)
        : await client.listRepos(args.limit);
      return { repos };
    },
  };
}
