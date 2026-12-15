/**
 * @file plugins/github/src/submitPullRequestReviewTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_submit_pull_request_review
 * @description
 * Submits a review on a pull request: a plain comment, an approval, or a request for changes.
 * Line-level review comments are deliberately not modelled here — they need a diff position the
 * model would have to derive — so this is the thread-level review GitHub itself shows in the PR's
 * review summary.
 *
 * @api-declaration
 * createSubmitPullRequestReviewTool(readToken) — returns the github_submit_pull_request_review
 *   RegisteredTool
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

interface SubmitReviewArgs {
  repo: string;
  number: number;
  body?: string;
  event?: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
  commit_id?: string;
}

function isSubmitReviewArgs(value: unknown): value is SubmitReviewArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isPositiveInteger(value.number)) return false;
  if (!isOptionalString(value.body)) return false;
  if (
    value.event !== undefined &&
    value.event !== 'APPROVE' &&
    value.event !== 'REQUEST_CHANGES' &&
    value.event !== 'COMMENT'
  ) {
    return false;
  }
  if (!isOptionalString(value.commit_id)) return false;
  if (value.event === undefined && (typeof value.body !== 'string' || !value.body.trim())) {
    return false;
  }
  return true;
}

export function createSubmitPullRequestReviewTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_submit_pull_request_review',
      description:
        'Submit a pull-request review: COMMENT, APPROVE, or REQUEST_CHANGES, with an optional body. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          number: { type: 'number', description: 'Pull request number.' },
          body: { type: 'string', description: 'Review body in Markdown.' },
          event: {
            type: 'string',
            enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'],
            description: 'Review action. Omit to leave a comment-only review.',
          },
          commit_id: { type: 'string', description: 'Optional commit SHA the review applies to.' },
        },
        required: ['repo', 'number'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSubmitReviewArgs(args)) {
        throw new Error(
          'github_submit_pull_request_review requires repo ("owner/name"), a positive number, and either a body or an event',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        review: await client.submitPullRequestReview(args.repo, args.number, {
          body: args.body,
          event: args.event,
          commit_id: args.commit_id,
        }),
      };
    },
  };
}
