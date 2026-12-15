/**
 * @file plugins/github/src/deleteFileTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_delete_file
 * @description
 * Deletes one file as a commit. The contents API needs the current blob sha, so the client reads
 * it first when the caller omits one; passing `sha` makes the delete fail if the file changed in
 * between. Deleting a path that does not exist is an explicit error, not a silent success.
 *
 * @api-declaration
 * createDeleteFileTool(readToken) — returns the github_delete_file RegisteredTool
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

interface DeleteFileArgs {
  repo: string;
  path: string;
  message: string;
  branch?: string;
  sha?: string;
}

function isDeleteFileArgs(value: unknown): value is DeleteFileArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.path !== 'string' || !value.path.trim()) return false;
  if (typeof value.message !== 'string' || !value.message.trim()) return false;
  if (!isOptionalString(value.branch)) return false;
  if (!isOptionalString(value.sha)) return false;
  return true;
}

export function createDeleteFileTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_delete_file',
      description:
        'Delete one file from a repository as a commit. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          path: { type: 'string', description: 'File path inside the repository.' },
          message: { type: 'string', description: 'Commit message.' },
          branch: {
            type: 'string',
            description: 'Branch to commit to. Defaults to the repository default branch.',
          },
          sha: {
            type: 'string',
            description:
              'Current blob SHA. Omit to resolve it automatically; pass it to fail if the file changed.',
          },
        },
        required: ['repo', 'path', 'message'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDeleteFileArgs(args)) {
        throw new Error(
          'github_delete_file requires repo ("owner/name"), a non-empty path, and a non-empty message',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        file: await client.deleteFile(args.repo, {
          path: args.path,
          message: args.message,
          branch: args.branch,
          sha: args.sha,
        }),
      };
    },
  };
}
