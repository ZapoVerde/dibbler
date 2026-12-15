/**
 * @file plugins/github/src/createIssueTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_issue
 * @description
 * Creates one issue in an allow-permitted repository. The write itself is GitHub's; the only
 * local decision is the per-user switch checked by githubWriteClientFor, so the model can never
 * create an issue on an account that has not opted in.
 *
 * @api-declaration
 * createCreateIssueTool(readToken) — returns the github_create_issue RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalString, isOptionalStringArray, isPositiveInteger, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface CreateIssueArgs {
  repo: string;
  title: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  milestone?: number;
}

function isCreateIssueArgs(value: unknown): value is CreateIssueArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.title !== 'string' || !value.title.trim()) return false;
  if (!isOptionalString(value.body)) return false;
  if (!isOptionalStringArray(value.labels)) return false;
  if (!isOptionalStringArray(value.assignees)) return false;
  if (value.milestone !== undefined && !isPositiveInteger(value.milestone)) return false;
  return true;
}

export function createCreateIssueTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_issue',
      description:
        'Create an issue in a GitHub repository the connected token can write to. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          title: { type: 'string', description: 'Issue title.' },
          body: { type: 'string', description: 'Issue body in Markdown.' },
          labels: { type: 'array', items: { type: 'string' }, description: 'Optional label names.' },
          assignees: { type: 'array', items: { type: 'string' }, description: 'Optional GitHub logins to assign.' },
          milestone: { type: 'number', description: 'Optional milestone number.' },
        },
        required: ['repo', 'title'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateIssueArgs(args)) {
        throw new Error('github_create_issue requires repo ("owner/name") and a non-empty title');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        issue: await client.createIssue(args.repo, {
          title: args.title,
          body: args.body,
          labels: args.labels,
          assignees: args.assignees,
          milestone: args.milestone,
        }),
      };
    },
  };
}
