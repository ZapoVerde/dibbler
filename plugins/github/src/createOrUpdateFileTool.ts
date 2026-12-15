/**
 * @file plugins/github/src/createOrUpdateFileTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_or_update_file
 * @description
 * Writes one text file through GitHub's contents API, creating it or replacing it in a single
 * commit. When `sha` is omitted the client reads the current blob sha first, so an update does not
 * require a separate get_file call; passing `sha` keeps the optimistic-concurrency check (a
 * changed file then fails rather than being overwritten). One file per call on purpose — a
 * multi-file commit needs the git tree API and is a different, larger operation.
 *
 * @api-declaration
 * createCreateOrUpdateFileTool(readToken) — returns the github_create_or_update_file RegisteredTool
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

interface CreateOrUpdateFileArgs {
  repo: string;
  path: string;
  content: string;
  message: string;
  branch?: string;
  sha?: string;
}

function isCreateOrUpdateFileArgs(value: unknown): value is CreateOrUpdateFileArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.path !== 'string' || !value.path.trim()) return false;
  if (typeof value.content !== 'string') return false;
  if (typeof value.message !== 'string' || !value.message.trim()) return false;
  if (!isOptionalString(value.branch)) return false;
  if (!isOptionalString(value.sha)) return false;
  return true;
}

export function createCreateOrUpdateFileTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_or_update_file',
      description:
        'Create or replace one text file in a repository as a commit. Text only, up to 1 MB; requires a branch that already exists unless the repository default is intended. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          path: { type: 'string', description: 'File path inside the repository, e.g. "src/index.ts".' },
          content: { type: 'string', description: 'Complete new file contents as plain text.' },
          message: { type: 'string', description: 'Commit message.' },
          branch: {
            type: 'string',
            description: 'Branch to commit to. Defaults to the repository default branch.',
          },
          sha: {
            type: 'string',
            description:
              'Current blob SHA for an update. Omit to resolve it automatically; pass it to fail instead of overwriting a changed file.',
          },
        },
        required: ['repo', 'path', 'content', 'message'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateOrUpdateFileArgs(args)) {
        throw new Error(
          'github_create_or_update_file requires repo ("owner/name"), a non-empty path, content, and a non-empty message',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        file: await client.createOrUpdateFile(args.repo, {
          path: args.path,
          content: args.content,
          message: args.message,
          branch: args.branch,
          sha: args.sha,
        }),
      };
    },
  };
}
