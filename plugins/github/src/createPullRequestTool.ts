/**
 * @file plugins/github/src/createPullRequestTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_pull_request
 * @description
 * Opens a pull request from an existing head branch into a base branch. It deliberately does not
 * create the branch or its commits — those are github_create_branch and
 * github_create_or_update_file — so a PR is always a review of something that already exists.
 *
 * @api-declaration
 * createCreatePullRequestTool(readToken) — returns the github_create_pull_request RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalBoolean, isOptionalString, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface CreatePullRequestArgs {
  repo: string;
  title: string;
  head: string;
  base: string;
  body?: string;
  draft?: boolean;
}

function isCreatePullRequestArgs(value: unknown): value is CreatePullRequestArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.title !== 'string' || !value.title.trim()) return false;
  if (typeof value.head !== 'string' || !value.head.trim()) return false;
  if (typeof value.base !== 'string' || !value.base.trim()) return false;
  if (!isOptionalString(value.body)) return false;
  if (!isOptionalBoolean(value.draft)) return false;
  return true;
}

export function createCreatePullRequestTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_pull_request',
      description:
        'Open a pull request from an existing head branch into a base branch. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          title: { type: 'string', description: 'Pull request title.' },
          head: {
            type: 'string',
            description: 'Source branch. For a branch in another fork, use "owner:branch".',
          },
          base: { type: 'string', description: 'Target branch, e.g. "main".' },
          body: { type: 'string', description: 'Pull request body in Markdown.' },
          draft: { type: 'boolean', description: 'Open as a draft (default false).' },
        },
        required: ['repo', 'title', 'head', 'base'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreatePullRequestArgs(args)) {
        throw new Error(
          'github_create_pull_request requires repo ("owner/name"), title, head, and base',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        pullRequest: await client.createPullRequest(args.repo, {
          title: args.title,
          head: args.head,
          base: args.base,
          body: args.body,
          draft: args.draft,
        }),
      };
    },
  };
}
