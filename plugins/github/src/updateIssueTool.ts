/**
 * @file plugins/github/src/updateIssueTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_update_issue
 * @description
 * Edits an existing issue or pull request's issue-shaped fields: title, body, open/closed state,
 * labels, assignees, and milestone. A pull request is an issue to this API, so it is reachable
 * here too; changing its code (base branch, merge) is a separate tool.
 *
 * @api-declaration
 * createUpdateIssueTool(readToken) — returns the github_update_issue RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import {
  isOptionalString,
  isOptionalStringArray,
  isPositiveInteger,
  isRecord,
  isRepo,
} from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface UpdateIssueArgs {
  repo: string;
  number: number;
  title?: string;
  body?: string;
  state?: 'open' | 'closed';
  state_reason?: 'completed' | 'not_planned' | 'reopened';
  labels?: string[];
  assignees?: string[];
  milestone?: number | null;
}

function isUpdateIssueArgs(value: unknown): value is UpdateIssueArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isPositiveInteger(value.number)) return false;
  if (!isOptionalString(value.title)) return false;
  if (!isOptionalString(value.body)) return false;
  if (value.state !== undefined && value.state !== 'open' && value.state !== 'closed') return false;
  if (
    value.state_reason !== undefined &&
    value.state_reason !== 'completed' &&
    value.state_reason !== 'not_planned' &&
    value.state_reason !== 'reopened'
  ) {
    return false;
  }
  if (!isOptionalStringArray(value.labels)) return false;
  if (!isOptionalStringArray(value.assignees)) return false;
  if (value.milestone !== undefined && value.milestone !== null && !isPositiveInteger(value.milestone)) {
    return false;
  }
  return true;
}

export function createUpdateIssueTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_update_issue',
      description:
        'Update an issue or pull request: title, body, open/closed state, labels, assignees, milestone. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'Issue or pull request number.' },
          title: { type: 'string', description: 'New title.' },
          body: { type: 'string', description: 'New body in Markdown. Use an empty string to clear it.' },
          state: { type: 'string', enum: ['open', 'closed'], description: 'Open or close the issue.' },
          state_reason: {
            type: 'string',
            enum: ['completed', 'not_planned', 'reopened'],
            description: 'Reason for the state change, when closing or reopening.',
          },
          labels: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replacement label set (an empty array clears all labels).',
          },
          assignees: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replacement assignee set (an empty array clears all assignees).',
          },
          milestone: {
            type: ['number', 'null'],
            description: 'Milestone number, or null to clear it.',
          },
        },
        required: ['repo', 'number'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdateIssueArgs(args)) {
        throw new Error(
          'github_update_issue requires repo ("owner/name") and a positive number; state must be open|closed',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        issue: await client.updateIssue(args.repo, args.number, {
          title: args.title,
          body: args.body,
          state: args.state,
          state_reason: args.state_reason,
          labels: args.labels,
          assignees: args.assignees,
          milestone: args.milestone,
        }),
      };
    },
  };
}
