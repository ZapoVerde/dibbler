/**
 * @file plugins/github/src/createReleaseTool.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — github_create_release
 * @description
 * Publishes a release and, when the tag does not exist yet, lets GitHub create it from
 * target_commitish. A draft or prerelease flag is passed through untouched; this tool never
 * decides that a release is ready on its own.
 *
 * @api-declaration
 * createCreateReleaseTool(readToken) — returns the github_create_release RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (GitHub API via io/github.ts)
 *     state_ownership: []
 *     external_io:     [GitHub REST API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isOptionalBoolean, isOptionalString, isRecord, isRepo } from './args.js';
import { githubWriteClientFor } from './clientForContext.js';
import type { TokenReader } from './readToken.js';

interface CreateReleaseArgs {
  repo: string;
  tag_name: string;
  target_commitish?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  generate_release_notes?: boolean;
}

function isCreateReleaseArgs(value: unknown): value is CreateReleaseArgs {
  if (!isRecord(value)) return false;
  if (!isRepo(value.repo)) return false;
  if (typeof value.tag_name !== 'string' || !value.tag_name.trim()) return false;
  if (!isOptionalString(value.target_commitish)) return false;
  if (!isOptionalString(value.name)) return false;
  if (!isOptionalString(value.body)) return false;
  if (!isOptionalBoolean(value.draft)) return false;
  if (!isOptionalBoolean(value.prerelease)) return false;
  if (!isOptionalBoolean(value.generate_release_notes)) return false;
  return true;
}

export function createCreateReleaseTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_create_release',
      description:
        'Create a GitHub release (GitHub creates the tag if it does not exist). Requires GitHub writes to be enabled in Settings.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          tag_name: { type: 'string', description: 'Tag to release, e.g. "v1.2.0".' },
          target_commitish: {
            type: 'string',
            description: 'Branch or commit to tag when the tag does not exist. Defaults to the default branch.',
          },
          name: { type: 'string', description: 'Release title.' },
          body: { type: 'string', description: 'Release notes in Markdown.' },
          draft: { type: 'boolean', description: 'Create as a draft.' },
          prerelease: { type: 'boolean', description: 'Mark as a prerelease.' },
          generate_release_notes: {
            type: 'boolean',
            description: 'Ask GitHub to generate release notes from commits and pull requests.',
          },
        },
        required: ['repo', 'tag_name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateReleaseArgs(args)) {
        throw new Error('github_create_release requires repo ("owner/name") and a non-empty tag_name');
      }
      const client = await githubWriteClientFor(ctx, readToken);
      return {
        release: await client.createRelease(args.repo, {
          tag_name: args.tag_name,
          target_commitish: args.target_commitish,
          name: args.name,
          body: args.body,
          draft: args.draft,
          prerelease: args.prerelease,
          generate_release_notes: args.generate_release_notes,
        }),
      };
    },
  };
}
