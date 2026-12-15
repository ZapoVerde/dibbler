/**
 * @file orchestrator/src/io/accessIdentity.ts
 * @stamp 2026-11-07
 * @architectural-role IO Wrapper — Cloudflare Access JWT verification and identity resolution
 * @description
 * Lets a request that already transited Cloudflare Access on dibbler.example.com (Google login
 * enforced at the edge, per docker-compose.yml's comment on that hostname) resolve straight to a
 * Dibbler user_id, as an alternative to pasting a DIBBLER_API_KEYS bearer key. Access forwards
 * the verified identity as a signed JWT in the Cf-Access-Jwt-Assertion header — trusting it
 * requires verifying that signature against Cloudflare's own published keys (JWKS) for the Access
 * team domain, not just reading the header, since anything reaching the orchestrator by a route
 * other than through Access could otherwise forge it. jose (not hand-rolled crypto) does that
 * verification — this is the same "use a real library for protocol/crypto correctness" precedent
 * this repo already sets with pg for the Postgres wire protocol, not the hand-roll-everything
 * pattern reserved for small self-contained things like the http routing in httpServer.ts.
 *
 * --- Where the email -> user_id mapping comes from ---
 * As of db/migrations/0097_user_admin_email.sql the mapping is household data: `users.email`, read
 * by an injected async lookup. That is what makes the Users tab work without a redeploy — adding a
 * member writes one row, and the next request resolves.
 *
 * DIBBLER_ACCESS_EMAILS remains as the second source, checked first: it is bootstrap/break-glass,
 * needing no database round trip, and it is the only thing that can still admit someone if the
 * members table is unreachable or misconfigured. Both are consulted inside one verified-JWT frame,
 * so neither can widen the other's authority — a match from either still required a valid
 * signature, issuer and audience first.
 *
 * --- Why this is still optional ---
 * Fully optional: if DIBBLER_ACCESS_TEAM_DOMAIN / DIBBLER_ACCESS_AUD aren't set,
 * userIdForAccessJwt is a permanent no-op — no JWKS fetch is ever attempted and the injected
 * lookup is never called. This is what keeps Open WebUI's traffic (container-to-container over
 * traefik-net, never through Cloudflare Access) and local dev/tests unaffected unless this is
 * explicitly configured. Note that DIBBLER_ACCESS_EMAILS is no longer required: an empty map plus
 * a DB lookup is a legitimate configuration.
 *
 * @api-declaration
 * parseAccessEmails(raw) — pure; throws on a malformed "email:userId" pair, same style as
 *   apiKeyStore.ts's parser
 * createAccessIdentityResolver(env, lookupEmail?) -> AccessIdentityResolver
 *   .userIdForAccessJwt(jwt) -> Promise<string | undefined> — never throws; undefined on any
 *     failure (bad signature, expired, wrong audience/issuer, unmapped email, feature unconfigured)
 *
 * @contract
 *   assertions:
 *     purity:          parseAccessEmails is pure; createAccessIdentityResolver's resolver is
 *                      impure (network IO to Cloudflare's JWKS endpoint, cached by jose, plus the
 *                      caller-supplied email lookup)
 *     state_ownership: [the email -> user_id map, the cached remote JWKS]
 *     external_io:     [Cloudflare's Access JWKS endpoint, the injected member lookup]
 */

import { createRemoteJWKSet, jwtVerify } from 'jose';

/** Resolves a verified Cloudflare Access email to a Dibbler user_id. Injected rather than
 *  imported so this module keeps no dependency on Postgres, and so the no-database construction
 *  every existing verify fixture uses remains valid. */
export type AccessEmailLookup = (email: string) => Promise<string | undefined>;

export interface AccessIdentityResolver {
  userIdForAccessJwt(jwt: string): Promise<string | undefined>;
}

export function parseAccessEmails(raw: string): Map<string, string> {
  const map = new Map<string, string>();

  for (const pair of raw.split(',')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [email, userId] = trimmed.split(':');
    if (!email || !userId) {
      throw new Error(`DIBBLER_ACCESS_EMAILS entry "${trimmed}" is not in "email:userId" form`);
    }
    map.set(email.toLowerCase(), userId);
  }

  return map;
}

const NOOP_RESOLVER: AccessIdentityResolver = {
  async userIdForAccessJwt() {
    return undefined;
  },
};

export function createAccessIdentityResolver(
  env: NodeJS.ProcessEnv = process.env,
  lookupEmail?: AccessEmailLookup,
): AccessIdentityResolver {
  const teamDomain = env.DIBBLER_ACCESS_TEAM_DOMAIN;
  const aud = env.DIBBLER_ACCESS_AUD;
  const emailsRaw = env.DIBBLER_ACCESS_EMAILS;

  // The JWT cannot be verified at all without these two; the email map is no longer required.
  if (!teamDomain || !aud) return NOOP_RESOLVER;

  const emailToUserId = emailsRaw ? parseAccessEmails(emailsRaw) : new Map<string, string>();
  const jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', teamDomain));

  return {
    async userIdForAccessJwt(jwt) {
      try {
        const { payload } = await jwtVerify(jwt, jwks, {
          issuer: teamDomain,
          audience: aud,
          algorithms: ['RS256'],
        });
        const rawEmail = typeof payload.email === 'string' ? payload.email : undefined;
        if (!rawEmail) return undefined;
        // Access returns the identity as Google presents it; compare case-insensitively so a
        // "Alice@Example.com" token still matches the row (and the unique index) stored lowercased.
        const email = rawEmail.toLowerCase();

        // Env first: no database round trip, and the only path that still works if the members
        // table is unavailable.
        const fromEnv = emailToUserId.get(email);
        if (fromEnv) return fromEnv;

        return lookupEmail ? await lookupEmail(email) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
