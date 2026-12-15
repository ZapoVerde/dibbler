/**
 * @file plugins/github/src/index.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as notes/web/calendar): an `info` object
 * and an async `registerTools`. The connector started read-only (docs/spec.md §6.12) and now also
 * exposes the mutating half of the same surface: issues and comments, pull requests including
 * merge and review, branches, file commits, releases, workflow dispatch, and repository
 * create/update/delete. Read and write are registered together because registration is
 * boot-time and household-wide while the permission to write is per user — each write handler
 * checks the caller's own switch through githubWriteClientFor before touching GitHub, so being
 * offered a tool is never the same thing as being allowed to use it.
 *
 * Unlike plugins/web, registration is unconditional: GitHub credentials are per-user
 * (io/userCredentials.ts), and plugin registration happens once at boot, not per request. There
 * is no single boot-time token whose absence could justify disabling the tools for everyone.
 * Instead each handler resolves the caller's own token through its already user-scoped ctx.db and
 * fails with an actionable NO_TOKEN_MESSAGE when that user has not connected GitHub yet.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns the read and write GitHub tools
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that read Postgres and call GitHub)
 *     state_ownership: []
 *     external_io:     [Postgres, via ctx.db; GitHub on each tool call]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createAddIssueCommentTool } from './addIssueCommentTool.js';
import { createCreateBranchTool } from './createBranchTool.js';
import { createCreateIssueTool } from './createIssueTool.js';
import { createCreateOrUpdateFileTool } from './createOrUpdateFileTool.js';
import { createCreatePullRequestTool } from './createPullRequestTool.js';
import { createCreateReleaseTool } from './createReleaseTool.js';
import { createCreateRepoTool } from './createRepoTool.js';
import { createDeleteBranchTool } from './deleteBranchTool.js';
import { createDeleteFileTool } from './deleteFileTool.js';
import { createDeleteRepoTool } from './deleteRepoTool.js';
import { createDispatchWorkflowTool } from './dispatchWorkflowTool.js';
import { createGetFileTool } from './getFileTool.js';
import { createGetIssueTool } from './getIssueTool.js';
import { createListCommitsTool } from './listCommitsTool.js';
import { createListReposTool } from './listReposTool.js';
import { createMergePullRequestTool } from './mergePullRequestTool.js';
import { createTokenReader } from './readToken.js';
import { createSearchIssuesTool } from './searchIssuesTool.js';
import { createSubmitPullRequestReviewTool } from './submitPullRequestReviewTool.js';
import { createUpdateIssueTool } from './updateIssueTool.js';
import { createUpdatePullRequestTool } from './updatePullRequestTool.js';
import { createUpdateRepoTool } from './updateRepoTool.js';

export const info = {
  id: 'github',
  name: 'GitHub',
  description:
    'Read and write GitHub access for the connected account: repositories, issues/pull requests, comments, commits, files, branches, releases, and workflows. Writes require the per-user switch in Settings.',
  config: [
    {
      key: 'github_token',
      kind: 'secret',
      scope: 'member',
      required: true,
      label: 'GitHub token',
      help: 'github.com → Settings → Developer settings → Personal access tokens. Read-only is enough unless you enable writes.',
      write: 'custom',
    },
  ],
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want this at all, or may want the
  // capability without its outside account (docs/modularity.md §1). Default-off.
  checkbox: true,
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  const readToken = createTokenReader(deps.secrets);
  return [
    // Read surface.
    createListReposTool(readToken),
    createSearchIssuesTool(readToken),
    createGetIssueTool(readToken),
    createListCommitsTool(readToken),
    createGetFileTool(readToken),

    // Write surface — each handler checks the caller's per-user switch first.
    createCreateIssueTool(readToken),
    createUpdateIssueTool(readToken),
    createAddIssueCommentTool(readToken),
    createCreatePullRequestTool(readToken),
    createUpdatePullRequestTool(readToken),
    createMergePullRequestTool(readToken),
    createSubmitPullRequestReviewTool(readToken),
    createCreateBranchTool(readToken),
    createDeleteBranchTool(readToken),
    createCreateOrUpdateFileTool(readToken),
    createDeleteFileTool(readToken),
    createCreateReleaseTool(readToken),
    createDispatchWorkflowTool(readToken),
    createCreateRepoTool(readToken),
    createUpdateRepoTool(readToken),
    createDeleteRepoTool(readToken),
  ];
}
