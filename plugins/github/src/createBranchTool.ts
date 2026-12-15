/**
 * @file plugins/github/src/createBranchTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_branch
 * @description
 * Creates a branch from an existing branch, tag, or commit. `from` defaults to the repository's
 * default branch; the client resolves whichever ref was given to a commit SHA first, because the
 * refs API creates a branch by SHA rather than by name.
 *
 * @api-declaration
 * createCreateBranchTool(readToken) — returns the github_create_branch RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalString, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface CreateBranchArgs {
  repo: string;
  name: string;
  from?: string;
}

function isCreateBranchArgs(value: unknown): value is CreateBranchArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.name !== 'string' || !value.name.trim()) return false;
  if (!isOptionalString(value.from)) return false;
  return true;
}

export function createCreateBranchTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_branch',
      description:
        'Create a branch from an existing branch, tag, or commit. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          name: { type: 'string', description: 'New branch name, without "refs/heads/".' },
          from: {
            type: 'string',
            description: 'Source branch, tag, or commit SHA. Defaults to the default branch.',
          },
        },
        required: ['repo', 'name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateBranchArgs(args)) {
        throw new Error('github_create_branch requires repo ("owner/name") and a non-empty name');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return { branch: await client.createBranch(args.repo, args.name, args.from) };
    },
  };
}
