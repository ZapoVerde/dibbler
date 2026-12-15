/**
 * @file plugins/github/src/getFileTool.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — github_get_file
 * @description
 * Reads one text file from a repository at an optional ref. Large or binary files come back as
 * metadata only (`content: null`, `truncated: true`) rather than pushing an unusable blob into
 * the model's context — io/github.ts owns the size ceiling. Read-only.
 *
 * @api-declaration
 * createGetFileTool(readToken) — returns the github_get_file RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { githubClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface GetFileArgs {
  repo: string;
  path: string;
  ref?: string;
}

function isGetFileArgs(value: unknown): value is GetFileArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.repo !== 'string' || !REPO_PATTERN.test(v.repo)) return false;
  if (typeof v.path !== 'string' || !v.path.trim()) return false;
  if (v.ref !== undefined && typeof v.ref !== 'string') return false;
  return true;
}

export function createGetFileTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_get_file',
      description:
        'Read one text file from a GitHub repository (large/binary files return metadata only). Read-only.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          path: { type: 'string', description: 'File path inside the repository, e.g. "src/index.ts".' },
          ref: {
            type: 'string',
            description: 'Optional branch, tag, or commit SHA. Defaults to the repository\'s default branch.',
          },
        },
        required: ['repo', 'path'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetFileArgs(args)) {
        throw new Error('github_get_file requires repo ("owner/name") and a non-empty path');
      }
      const client = await githubClientFor(ctx, readToken);
      return { file: await client.getFile(args.repo, args.path, args.ref) };
    },
  };
}
