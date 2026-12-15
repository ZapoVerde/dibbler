/**
 * @file frontend/src/api/types/integrations.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written GitHub and WhatsApp integration status shapes
 * @description
 * The wire shapes for the per-member integrations: the GitHub credential status (the login is
 * non-secret and shown back; the token never is) and this member's own WhatsApp bridge
 * session plus its pairing-code result. There is no cross-member view of either.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * GithubCredentialStatus — whether a token is stored, its login label and the write opt-in
 * WhatsappStatus, WhatsappLinkResult — the bridge session state and a pairing code to type on
 *   the phone
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** Per-user GitHub connection status (GET/POST/DELETE /v1/github/credential). `label` is the
 *  GitHub login the token belongs to — non-secret, so it is safe to show back; the token is not. */
export interface GithubCredentialStatus {
  configured: boolean;
  label: string | null;
  updatedAt: string | null;
  /** Whether this user has opted into GitHub writes. Defaults false; the token's own scopes are
   *  the second gate, so a read-only token can be connected with writes enabled and simply fail
   *  on the first write with GitHub's own 403. */
  writeEnabled: boolean;
}

/** GET /v1/me/whatsapp — this member's own bridge session. There is no cross-member view. */
export interface WhatsappStatus {
  available: boolean;
  state: 'connected' | 'linking' | 'disconnected' | 'logged_out' | 'unavailable';
  linkedJid: string | null;
  lastSeen: string | null;
  pairingCode: string | null;
  expiresAt: string | null;
  reason?: string;
}

/** POST /v1/me/whatsapp/link — a pairing code to type on the phone. */
export interface WhatsappLinkResult {
  mode: 'code';
  code: string;
  expiresAt: string | null;
}
