/**
 * @file plugins/github/src/updateRepoTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_update_repo
 * @description
 * Edits repository metadata: description, visibility, archived state, default branch, homepage,
 * and topics. It cannot rename a repository — GitHub treats that as a different, redirect-aware
 * operation, and the intents that would ask for it ("rename the repo") deserve their own explicit
 * tool rather than a field buried in this one.
 *
 * @api-declaration
 * createUpdateRepoTool(readToken) — returns the github_update_repo RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalBoolean, isOptionalString, isOptionalStringArray, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface UpdateRepoArgs {
  repo: string;
  description?: string;
  private?: boolean;
  archived?: boolean;
  default_branch?: string;
  homepage?: string;
  topics?: string[];
}

function isUpdateRepoArgs(value: unknown): value is UpdateRepoArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (!isOptionalString(value.description)) return false;
  if (!isOptionalBoolean(value.private)) return false;
  if (!isOptionalBoolean(value.archived)) return false;
  if (!isOptionalString(value.default_branch)) return false;
  if (!isOptionalString(value.homepage)) return false;
  if (!isOptionalStringArray(value.topics)) return false;
  return true;
}

export function createUpdateRepoTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_update_repo',
      description:
        'Update repository metadata: description, visibility, archived state, default branch, homepage, topics. Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          description: { type: 'string', description: 'New description.' },
          private: { type: 'boolean', description: 'Change visibility.' },
          archived: { type: 'boolean', description: 'Archive or unarchive the repository.' },
          default_branch: { type: 'string', description: 'New default branch name.' },
          homepage: { type: 'string', description: 'Homepage URL. Use an empty string to clear it.' },
          topics: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replacement topic list (an empty array clears all topics).',
          },
        },
        required: ['repo'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdateRepoArgs(args)) {
        throw new Error(
          'github_update_repo requires repo ("owner/name"); description, default_branch, and homepage must be strings when present',
        );
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        repo: await client.updateRepo(args.repo, {
          description: args.description,
          private: args.private,
          archived: args.archived,
          default_branch: args.default_branch,
          homepage: args.homepage,
          topics: args.topics,
        }),
      };
    },
  };
}
