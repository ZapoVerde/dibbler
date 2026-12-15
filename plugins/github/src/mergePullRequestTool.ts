/**
 * @file plugins/github/src/mergePullRequestTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_merge_pull_request
 * @description
 * Merges a pull request. This is the highest-consequence single tool in the connector: it lands
 * code on a real branch. GitHub's own branch protection, required checks, and review rules still
 * apply server-side, and their refusals come back as GitHub's 405/409/422 message rather than
 * being bypassed here. Passing `sha` pins the merge to the head commit the caller reviewed, so a
 * push that arrived in between cannot be merged accidentally.
 *
 * @api-declaration
 * createMergePullRequestTool(readToken) — returns the github_merge_pull_request RegisteredTool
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

interface MergePullRequestArgs {
  repo: string;
  number: number;
  merge_method?: 'merge' | 'squash' | 'rebase';
  commit_title?: string;
  commit_message?: string;
  sha?: string;
}

function isMergePullRequestArgs(value: unknown): value is MergePullRequestArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isPositiveInteger(value.number)) return false;
  if (
    value.merge_method !== undefined &&
    value.merge_method !== 'merge' &&
    value.merge_method !== 'squash' &&
    value.merge_method !== 'rebase'
  ) {
    return false;
  }
  if (!isOptionalString(value.commit_title)) return false;
  if (!isOptionalString(value.commit_message)) return false;
  if (!isOptionalString(value.sha)) return false;
  return true;
}

export function createMergePullRequestTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_merge_pull_request',
      description:
        'Merge a pull request. Branch protection and required checks still apply. Pass sha to pin the merge to a specific head commit. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'Pull request number.' },
          merge_method: {
            type: 'string',
            enum: ['merge', 'squash', 'rebase'],
            description: 'Merge strategy. Defaults to the repository setting.',
          },
          commit_title: { type: 'string', description: 'Title for the merge commit.' },
          commit_message: { type: 'string', description: 'Body for the merge commit.' },
          sha: {
            type: 'string',
            description: 'Head commit SHA the caller expects; the merge fails if it has moved.',
          },
        },
        required: ['repo', 'number'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isMergePullRequestArgs(args)) {
        throw new Error(
          'github_merge_pull_request requires repo ("owner/name") and a positive number; merge_method must be merge|squash|rebase',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        merge: await client.mergePullRequest(args.repo, args.number, {
          merge_method: args.merge_method,
          commit_title: args.commit_title,
          commit_message: args.commit_message,
          sha: args.sha,
        }),
      };
    },
  };
}
