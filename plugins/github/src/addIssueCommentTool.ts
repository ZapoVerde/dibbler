/**
 * @file plugins/github/src/addIssueCommentTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_add_issue_comment
 * @description
 * Posts one plain comment on an issue or pull request. This is the conversational write: it adds
 * a message to the thread without changing code, labels, or state.
 *
 * @api-declaration
 * createAddIssueCommentTool(readToken) — returns the github_add_issue_comment RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isPositiveInteger, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface AddIssueCommentArgs {
  repo: string;
  number: number;
  body: string;
}

function isAddIssueCommentArgs(value: unknown): value is AddIssueCommentArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isPositiveInteger(value.number)) return false;
  return typeof value.body === 'string' && value.body.trim().length > 0;
}

export function createAddIssueCommentTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_add_issue_comment',
      description:
        'Post a comment on a GitHub issue or pull request. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'Issue or pull request number.' },
          body: { type: 'string', description: 'Comment body in Markdown.' },
        },
        required: ['repo', 'number', 'body'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isAddIssueCommentArgs(args)) {
        throw new Error(
          'github_add_issue_comment requires repo ("owner/name"), a positive number, and a non-empty body',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return { comment: await client.addIssueComment(args.repo, args.number, args.body) };
    },
  };
}
