/**
 * @file plugins/github/src/clientForContext.ts
 * @stamp 2026-10-31
 * @architectural-role Orchestrator — resolves a token, then constructs a GitHub client
 * @description
 * Every GitHub tool needs the same steps before it can do anything: read this caller's token
 * from the already-scoped session, and build a per-call GithubClient with it. Kept in one place
 * so the tools cannot drift on the "no token" error or accidentally share a client across users.
 * The write variant adds the per-user opt-in check first, so a mutating tool is refused before
 * the token is even resolved when its owner has not enabled writes.
 *
 * @api-declaration
 * githubClientFor(ctx, readToken) -> Promise<GithubClient> — throws NO_TOKEN_MESSAGE if unset
 * githubWriteClientFor(ctx, readToken) -> Promise<GithubClient> — additionally throws
 *   WRITE_DISABLED_MESSAGE unless this user's write_enabled switch is on
 *
 * @contract
 *   assertions:
 *     purity:          impure (DB read + constructs a network client)
 *     state_ownership: []
 *     external_io:     [Postgres via ctx.db]
 */

import type { GithubClient } from '@dibbler/orchestrator/github';
import { createGithubClient } from '@dibbler/orchestrator/github';
import type { ToolHandlerContext } from '@dibbler/orchestrator/tool-registry';
import { readGithubWriteEnabled } from '@dibbler/orchestrator/user-github-settings';
import { NO_TOKEN_MESSAGE, type TokenReader } from './readToken.js';

/** The actionable refusal a write tool gives when its owner has not opted in. The switch and the
 *  token live on the same Settings page, so one sentence points at both. */
export const WRITE_DISABLED_MESSAGE =
  'GitHub writes are disabled for this account. Open Settings → Integrations → GitHub, turn on ' +
  '"Allow writes", and use a token whose scopes permit the action you are asking for.';

export async function githubClientFor(
  ctx: ToolHandlerContext,
  readToken: TokenReader,
): Promise<GithubClient> {
  const token = await readToken(ctx.db);
  if (!token) throw new Error(NO_TOKEN_MESSAGE);
  return createGithubClient({ token });
}

/** Every mutating handler goes through here: check the caller's own switch first, then resolve
 *  the caller's own token. The check reads through ctx.db, which invokeTool already scoped to
 *  this user, so it cannot be talked out of user A's setting by anything in the arguments. */
export async function githubWriteClientFor(
  ctx: ToolHandlerContext,
  readToken: TokenReader,
): Promise<GithubClient> {
  if (!(await readGithubWriteEnabled(ctx.db))) throw new Error(WRITE_DISABLED_MESSAGE);
  return githubClientFor(ctx, readToken);
}
