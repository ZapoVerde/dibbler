/**
 * @file plugins/github/src/createRepoTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_repo
 * @description
 * Creates a repository under the connected user or, when `org` is supplied, under an organization
 * the token can write to. Deliberately minimal creation fields: name, description, visibility,
 * and auto_init. Templates, licensing, and team permissions stay in GitHub's own UI.
 *
 * @api-declaration
 * createCreateRepoTool(readToken) — returns the github_create_repo RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalBoolean, isOptionalString, isRecord, OWNER_PATTERN } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface CreateRepoArgs {
  name: string;
  description?: string;
  private?: boolean;
  auto_init?: boolean;
  org?: string;
}

function isCreateRepoArgs(value: unknown): value is CreateRepoArgs {
  if (!isRecord(value)) return false;
  if (typeof value.name !== 'string' || !value.name.trim()) return false;
  if (!isOptionalString(value.description)) return false;
  if (!isOptionalBoolean(value.private)) return false;
  if (!isOptionalBoolean(value.auto_init)) return false;
  if (value.org !== undefined && (typeof value.org !== 'string' || !OWNER_PATTERN.test(value.org))) {
    return false;
  }
  return true;
}

export function createCreateRepoTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_repo',
      description:
        'Create a repository for the connected user, or under an organization when org is given. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Repository name.' },
          description: { type: 'string', description: 'Short description.' },
          private: { type: 'boolean', description: 'Private repository (default GitHub setting is public).' },
          auto_init: { type: 'boolean', description: 'Initialize with a README commit.' },
          org: { type: 'string', description: 'Optional organization owner; omit for the current user.' },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateRepoArgs(args)) {
        throw new Error('github_create_repo requires a non-empty name; org must be a valid owner name');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        repo: await client.createRepo({
          name: args.name,
          description: args.description,
          private: args.private,
          auto_init: args.auto_init,
          org: args.org,
        }),
      };
    },
  };
}
