/**
 * @file orchestrator/src/server/admin/usersRoutes/members.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the admin member handlers (household rows through the users store)
 * @description
 * The four handlers behind the Users tab's member table:
 *
 *   GET    /v1/admin/users              every member (never the system row)
 *   POST   /v1/admin/users              create { name, email?, isAdmin?, privateSections? }
 *   POST   /v1/admin/users/:id          partial patch { name?, email?, isAdmin?, privateSections? }
 *   DELETE /v1/admin/users/:id/access   revoke the Access mapping (the row and its data stay)
 *
 * Gated by the route-level admin check in adminGate.ts (the static admin key, or an Access
 * identity resolving to a member with users.is_admin) — deliberately not by is_admin alone, so the
 * static operator key can always reach this panel and repair a misconfigured flag or policy.
 *
 * Two things this module is careful about:
 * 1. "Remove" is revocation, never deletion. 43 of users' foreign keys do not cascade, so deleting
 *    a member who owns data would fail anyway; clearing `email` stops them authenticating and
 *    leaves everything they wrote intact. A separate "delete member and all their data" action is
 *    not built.
 * 2. Adding an email does not grant access on its own — Cloudflare must also admit the address.
 *    The response says so and the UI repeats it, because the failure mode otherwise is "I added
 *    them and it doesn't work".
 *
 * Body parsing lives in usersParsing.ts; nothing here validates a payload field itself.
 *
 * @api-declaration
 * handleAdminUsersList(res, deps) — GET /v1/admin/users
 * handleAdminUserCreate(req, res, deps) — POST /v1/admin/users
 * handleAdminUserUpdate(req, res, deps, userId) — POST /v1/admin/users/:id
 * handleAdminUserRevokeAccess(res, deps, userId) — DELETE /v1/admin/users/:id/access
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres through the users admin store)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../../../io/logger.js';
import { createUserAdminStore } from '../../../io/users.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../../httpUtils.js';
import type { AdminRouteDeps } from '../deps.js';
import { describeMembers, parseCreateBody, parseUpdateBody } from '../usersParsing.js';

/** Postgres 23505 (unique_violation) surfaces through pg as `{ code }` on the error. Matching on
 *  the code rather than the message keeps this working if the index is ever renamed. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export async function handleAdminUsersList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const users = await createUserAdminStore(deps.db, deps.memberOpsDb).list();
  sendJson(res, 200, describeMembers(users));
}

export async function handleAdminUserCreate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = parseCreateBody(raw);
  if (!body) {
    sendJson(res, 400, {
      error: 'expected { name: non-empty string, email?: a valid address, isAdmin?: boolean, privateSections?: boolean }',
    });
    return;
  }

  const store = createUserAdminStore(deps.db, deps.memberOpsDb);
  try {
    const user = await store.create(body);
    // A newly-added address is not in Cloudflare's policy yet, so say what is still required. The
    // panel cannot verify the edge, and a silent success here is the confusing case.
    sendJson(res, 201, {
      user,
      next: body.email
        ? 'Added. This address also has to be admitted by the Cloudflare Access application before sign-in works — use Sync to Cloudflare, or add it in the Zero Trust dashboard.'
        : 'Added. This member has no email, so they can only sign in with an API key.',
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      sendJson(res, 409, { error: 'another member already uses that email address' });
      return;
    }
    log.error('failed to create a workspace member', err);
    sendJson(res, 500, { error: 'failed to create the member' });
  }
}

export async function handleAdminUserUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
  userId: string,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const patch = parseUpdateBody(raw);
  if (!patch) {
    sendJson(res, 400, {
      error: 'expected at least one of { name?, email?, isAdmin?: boolean, privateSections?: boolean }',
    });
    return;
  }

  try {
    const user = await createUserAdminStore(deps.db, deps.memberOpsDb).update(userId, patch);
    if (!user) {
      sendJson(res, 404, { error: 'user not found' });
      return;
    }
    sendJson(res, 200, { user });
  } catch (err) {
    if (isUniqueViolation(err)) {
      sendJson(res, 409, { error: 'another member already uses that email address' });
      return;
    }
    log.error(`failed to update workspace member ${userId}`, err);
    sendJson(res, 500, { error: 'failed to update the member' });
  }
}

export async function handleAdminUserRevokeAccess(
  res: ServerResponse,
  deps: AdminRouteDeps,
  userId: string,
): Promise<void> {
  try {
    const user = await createUserAdminStore(deps.db, deps.memberOpsDb).clearEmail(userId);
    if (!user) {
      sendJson(res, 404, { error: 'user not found' });
      return;
    }
    // Deliberately explicit about what was *not* done: the row and everything it owns survive.
    sendJson(res, 200, {
      user,
      note: 'Access revoked. The member and everything they wrote are untouched — only the sign-in mapping was cleared.',
    });
  } catch (err) {
    log.error(`failed to revoke access for member ${userId}`, err);
    sendJson(res, 500, { error: 'failed to revoke access' });
  }
}
