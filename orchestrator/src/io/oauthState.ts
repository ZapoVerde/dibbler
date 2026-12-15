/**
 * @file orchestrator/src/io/oauthState.ts
 * @stamp 2026-11-07
 * @architectural-role Pure Function — signed, user-carrying OAuth state
 * @description
 * The per-user OAuth flows need the callback to know which member started the consent. The
 * callback is a plain browser GET from Google: it carries no API key and, under key mode, no
 * Cloudflare Access header either, so the user id cannot be read from the request.
 *
 * State is therefore signed rather than looked up: `base64url(json).base64url(hmac)` carrying
 * { userId, kind, exp, nonce }. The HMAC key is derived from a server secret with a fixed,
 * versioned label, so one secret cannot be replayed across purposes. Verification is constant-time
 * and rejects anything expired or malformed. A callback can only ever complete a flow this server
 * minted for that member, which is what stops one person from writing their token into another
 * member's row.
 *
 * Stateless on purpose: a restart between "Connect" and Google's redirect must not invalidate the
 * flow, and multiple orchestrator instances would otherwise need shared nonce storage. The
 * authorization code itself is single-use at Google, so the state does not need a replay store.
 *
 * @api-declaration
 * OAuthStateKind — 'gmail' | 'calendar' | 'drive'
 * OAuthStatePayload — { userId, kind }
 * createOAuthStateSigner(secret) -> OAuthStateSigner
 *   .mint(payload) -> string
 *   .verify(state) -> OAuthStatePayload | undefined — never throws
 *
 * @contract
 *   assertions:
 *     purity:          pure apart from the clock and random nonce
 *     state_ownership: [the derived HMAC key]
 *     external_io:     []
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type OAuthStateKind = 'gmail' | 'calendar' | 'drive';

/** The runtime counterpart to OAuthStateKind. `verify` used to spell the union out a second time
 *  (`kind !== 'gmail' && kind !== 'calendar'`), so widening the type alone minted states that the
 *  same module then rejected — exactly the drift this list prevents for the next kind. */
const OAUTH_STATE_KINDS: ReadonlySet<string> = new Set<OAuthStateKind>(['gmail', 'calendar', 'drive']);

export interface OAuthStatePayload {
  userId: string;
  kind: OAuthStateKind;
}

export interface OAuthStateSigner {
  mint(payload: OAuthStatePayload): string;
  verify(state: string | undefined): OAuthStatePayload | undefined;
}

/** Long enough for a consent screen, short enough that a leaked URL stops working. */
const STATE_TTL_MS = 10 * 60_000;

export function createOAuthStateSigner(secret: string): OAuthStateSigner {
  // Domain separation: this key is only ever used for OAuth state, never for anything else the
  // deployment secret might also protect.
  const key = createHmac('sha256', secret).update('dibbler:oauth-state:v1').digest();

  function sign(body: string): string {
    return createHmac('sha256', key).update(body).digest('base64url');
  }

  return {
    mint({ userId, kind }) {
      const body = Buffer.from(
        JSON.stringify({
          userId,
          kind,
          exp: Date.now() + STATE_TTL_MS,
          nonce: randomBytes(12).toString('base64url'),
        }),
        'utf8',
      ).toString('base64url');
      return `${body}.${sign(body)}`;
    },

    verify(state) {
      if (!state) return undefined;
      const [body, mac] = state.split('.');
      if (!body || !mac) return undefined;

      const presented = Buffer.from(mac);
      const expected = Buffer.from(sign(body));
      if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return undefined;

      try {
        const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
        if (typeof parsed.userId !== 'string' || !parsed.userId) return undefined;
        if (typeof parsed.kind !== 'string' || !OAUTH_STATE_KINDS.has(parsed.kind)) return undefined;
        if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return undefined;
        return { userId: parsed.userId, kind: parsed.kind as OAuthStateKind };
      } catch {
        return undefined;
      }
    },
  };
}
