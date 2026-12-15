/**
 * @file plugins/github/src/updatePullRequestTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_update_pull_request
 * @description
 * Edits a pull request's own fields: title, body, open/closed state, and target base branch.
 * Closing a PR this way does not merge it; merging is github_merge_pull_request.
 *
 * @api-declaration
 * createUpdatePullRequestTool(readToken) — returns the github_update_pull_request RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalString, isPositiveInteger, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface UpdatePullRequestArgs {
  repo: string;
  number: number;
  title?: string;
  body?: string;
  state?: 'open' | 'closed';
  base?: string;
}

function isUpdatePullRequestArgs(value: unknown): value is UpdatePullRequestArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isPositiveInteger(value.number)) return false;
  if (!isOptionalString(value.title)) return false;
  if (!isOptionalString(value.body)) return false;
  if (value.state !== undefined && value.state !== 'open' && value.state !== 'closed') return false;
  if (!isOptionalString(value.base)) return false;
  return true;
}

export function createUpdatePullRequestTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_update_pull_request',
      description:
        'Update a pull request: title, body, open/closed state, or target base branch. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'Pull request number.' },
          title: { type: 'string', description: 'New title.' },
          body: { type: 'string', description: 'New body in Markdown. Use an empty string to clear it.' },
          state: { type: 'string', enum: ['open', 'closed'], description: 'Open or close the pull request.' },
          base: { type: 'string', description: 'New target branch.' },
        },
        required: ['repo', 'number'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdatePullRequestArgs(args)) {
        throw new Error(
          'github_update_pull_request requires repo ("owner/name") and a positive number; state must be open|closed',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        pullRequest: await client.updatePullRequest(args.repo, args.number, {
          title: args.title,
          body: args.body,
          state: args.state,
          base: args.base,
        }),
      };
    },
  };
}
