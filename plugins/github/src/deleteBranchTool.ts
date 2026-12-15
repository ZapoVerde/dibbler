/**
 * @file plugins/github/src/deleteBranchTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_delete_branch
 * @description
 * Deletes a branch ref. GitHub refuses to delete a protected branch or the repository's default
 * branch, and that refusal is surfaced verbatim rather than worked around. Commits that are not
 * reachable from another ref become eligible for garbage collection, which is why the description
 * says so explicitly.
 *
 * @api-declaration
 * createDeleteBranchTool(readToken) — returns the github_delete_branch RegisteredTool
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

interface DeleteBranchArgs {
  repo: string;
  name: string;
}

function isDeleteBranchArgs(value: unknown): value is DeleteBranchArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  return typeof value.name === 'string' && value.name.trim().length > 0;
}

export function createDeleteBranchTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_delete_branch',
      description:
        'Delete a non-default, unprotected branch. Commits only reachable from it become collectible. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          name: { type: 'string', description: 'Branch name, without "refs/heads/".' },
        },
        required: ['repo', 'name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDeleteBranchArgs(args)) {
        throw new Error('github_delete_branch requires repo ("owner/name") and a non-empty name');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      await client.deleteBranch(args.repo, args.name);
      return { deleted: true, repo: args.repo, branch: args.name };
    },
  };
}
