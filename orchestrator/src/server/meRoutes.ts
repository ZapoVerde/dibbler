/**
 * @file orchestrator/src/server/meRoutes.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the caller's own profile
 * @description
 * GET/PATCH /v1/me. User-scoped rather than admin-gated: this is the one Settings surface every
 * member owns, so the resolved user_id — never a body field — decides whose row is read or
 * written (principles.md §4).
 *
 * Deliberately narrow. A member may change their display name; that is the whole writable surface.
 * The sign-in email is returned for display but cannot be set here: `users.email` is the mapping
 * Cloudflare Access resolves against and the sync pushes to the edge, so changing it is an
 * administrative act (Settings → Users), not a profile preference. Making it writable here would
 * let a member rewrite which identity is admitted as them.
 *
 * The row is read through io/users.ts's store, so the shape matches /v1/admin/users exactly and
 * the effective-admin rule stays in one place.
 *
 * @api-declaration
 * handleMeGet(req, res, deps) — GET /v1/me
 * handleMeUpdate(req, res, deps) — PATCH /v1/me { name }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, request body)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { PostgresClient } from '../io/postgres.js';
import { MAX_MEMBER_NAME_LENGTH, createUserAdminStore } from '../io/users.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface MeRouteDeps {
  db: PostgresClient;
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
}

function sendProfile(
  res: ServerResponse,
  user: { userId: string; name: string; email: string | null },
): void {
  sendJson(res, 200, { userId: user.userId, name: user.name, email: user.email });
}

export async function handleMeGet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: MeRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  const user = await createUserAdminStore(deps.db).findById(userId);
  if (!user) {
    // A bearer key maps a key to a user_id; the row is what data belongs to. A key without a row
    // is a valid session against an empty scope everywhere else, so say that plainly rather than
    // pretending the member exists.
    sendJson(res, 404, { error: 'no workspace member row for this identity' });
    return;
  }
  sendProfile(res, user);
}

export async function handleMeUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: MeRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = (raw ?? {}) as Record<string, unknown>;
  if (typeof body.name !== 'string' || !body.name.trim()) {
    sendJson(res, 400, { error: 'expected { name: non-empty string }' });
    return;
  }
  const name = body.name.trim();
  if (name.length > MAX_MEMBER_NAME_LENGTH) {
    sendJson(res, 400, { error: `name must be at most ${MAX_MEMBER_NAME_LENGTH} characters` });
    return;
  }

  // Only `name` is read from the body. Email, isAdmin and privateSections are admin decisions
  // (Settings → Users) and are never accepted here, even if a caller sends them.
  const user = await createUserAdminStore(deps.db).update(userId, { name });
  if (!user) {
    sendJson(res, 404, { error: 'no workspace member row for this identity' });
    return;
  }
  sendProfile(res, user);
}
