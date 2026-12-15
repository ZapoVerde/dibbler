/**
 * @file plugins/github/src/deleteRepoTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_delete_repo
 * @description
 * Deletes a repository. The most destructive operation in the connector and deliberately not
 * softened with an invented confirmation step: the workspace's gate is the per-user write switch
 * plus the token's own permission (`delete_repo` for a classic token, Administration write for a
 * fine-grained one). GitHub itself requires that permission, so a token meant only for issues can
 * never reach this call. Deletion is permanent; there is no undo through this API.
 *
 * @api-declaration
 * createDeleteRepoTool(readToken) — returns the github_delete_repo RegisteredTool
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

interface DeleteRepoArgs {
  repo: string;
}

function isDeleteRepoArgs(value: unknown): value is DeleteRepoArgs {
  return isRecord(value) && isRepo(value.repo);
}

export function createDeleteRepoTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_delete_repo',
      description:
        'Permanently delete a repository. Requires a token with repository-deletion permission and GitHub writes enabled in Settings. There is no undo.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
        },
        required: ['repo'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDeleteRepoArgs(args)) {
        throw new Error('github_delete_repo requires repo ("owner/name")');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      await client.deleteRepo(args.repo);
      return { deleted: true, repo: args.repo };
    },
  };
}
