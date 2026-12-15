/**
 * @file plugins/github/src/readToken.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — resolves the calling user's GitHub token
 * @description
 * Adapter between the plugin and io/userCredentials.ts. The tool handler's ctx.db is already
 * scoped to the authenticated user by invokeTool (server/openApiToolServer.ts), so reading
 * `github_token` through it is automatically RLS-safe — user B's session cannot see user A's row.
 * The cipher is captured once at registration, never per call.
 *
 * @api-declaration
 * TokenReader — (already-scoped DbSession) => Promise<string | undefined>
 * NO_TOKEN_MESSAGE — the actionable error tools throw when no token is configured
 * createTokenReader(cipher) -> TokenReader
 *
 * @contract
 *   assertions:
 *     purity:          impure (decrypts a DB-read ciphertext)
 *     state_ownership: []
 *     external_io:     [Postgres, via the DbSession it is given]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { PluginSecrets } from '@dibbler/orchestrator/plugin-secrets';

export type TokenReader = (db: DbSession) => Promise<string | undefined>;

export const NO_TOKEN_MESSAGE =
  'No GitHub token is configured for this user. Open Settings → Integrations → GitHub and save a ' +
  'personal access token, then try again.';

export function createTokenReader(secrets: PluginSecrets): TokenReader {
  // Through the capability, not a cipher: the token is a per-member secret this package declares,
  // read on the caller's own session so RLS still decides whose row it is. A package that asked for
  // a name it had not declared would get a thrown error rather than somebody else's token.
  return (db) => secrets.userCredential(db, 'github_token');
}
