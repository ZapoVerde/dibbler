/**
 * @file plugins/github/src/dispatchWorkflowTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_dispatch_workflow
 * @description
 * Requests a workflow_dispatch run on a ref. GitHub answers 204 with no body, so success means
 * "the run was queued", not "the run passed"; the caller reads Actions for the outcome. The
 * workflow id may be the numeric id or the file name (e.g. "ci.yml"). Fine-grained tokens need
 * Actions write permission, classic tokens need `workflow`.
 *
 * @api-declaration
 * createDispatchWorkflowTool(readToken) — returns the github_dispatch_workflow RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface DispatchWorkflowArgs {
  repo: string;
  workflow_id: string;
  ref: string;
  inputs?: Record<string, string>;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) return false;
  return Object.values(value).every((entry) => typeof entry === 'string');
}

function isDispatchWorkflowArgs(value: unknown): value is DispatchWorkflowArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.workflow_id !== 'string' || !value.workflow_id.trim()) return false;
  if (typeof value.ref !== 'string' || !value.ref.trim()) return false;
  if (value.inputs !== undefined && !isStringRecord(value.inputs)) return false;
  return true;
}

export function createDispatchWorkflowTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_dispatch_workflow',
      description:
        'Queue a workflow_dispatch run for a workflow on a ref. Returns once GitHub accepts the dispatch, not when the run finishes. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          workflow_id: {
            type: 'string',
            description: 'Workflow numeric id or file name, e.g. "ci.yml".',
          },
          ref: { type: 'string', description: 'Branch or tag to run the workflow on.' },
          inputs: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Optional workflow_dispatch inputs, all string-valued.',
          },
        },
        required: ['repo', 'workflow_id', 'ref'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDispatchWorkflowArgs(args)) {
        throw new Error(
          'github_dispatch_workflow requires repo ("owner/name"), a non-empty workflow_id and ref, and string-valued inputs',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      await client.dispatchWorkflow(args.repo, args.workflow_id, {
        ref: args.ref,
        inputs: args.inputs,
      });
      return {
        dispatched: true,
        repo: args.repo,
        workflow: args.workflow_id,
        ref: args.ref,
      };
    },
  };
}
