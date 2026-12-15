/**
 * @file plugins/github/src/listCommitsTool.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — github_list_commits
 * @description
 * Lists recent commits on a repository, optionally pinned to a branch/tag/SHA via `ref`. The
 * result is the commit log only — never a diff — which keeps responses small and makes the tool
 * suited to "what changed lately?" rather than code review. Read-only.
 *
 * @api-declaration
 * createListCommitsTool(readToken) — returns the github_list_commits RegisteredTool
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

interface ListCommitsArgs {
  repo: string;
  ref?: string;
  limit?: number;
}

function isListCommitsArgs(value: unknown): value is ListCommitsArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.repo !== 'string' || !REPO_PATTERN.test(v.repo)) return false;
  if (v.ref !== undefined && typeof v.ref !== 'string') return false;
  if (v.limit !== undefined && typeof v.limit !== 'number') return false;
  return true;
}

export function createListCommitsTool(readToken: TokenReader): RegisteredTool {
  return {
    definition: {
      name: 'github_list_commits',
      description: 'List recent commits on a GitHub repository, newest first. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as "owner/name".' },
          ref: {
            type: 'string',
            description: 'Optional branch, tag, or commit SHA. Defaults to the repository\'s default branch.',
          },
          limit: { type: 'number', description: 'Maximum results (1-50). Defaults to 20.' },
        },
        required: ['repo'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isListCommitsArgs(args)) {
        throw new Error('github_list_commits requires repo ("owner/name"); ref and limit are optional');
      }
      const client = await githubClientFor(ctx, readToken);
      const commits = await client.listCommits(args.repo, { ref: args.ref, limit: args.limit });
      return { commits };
    },
  };
}
