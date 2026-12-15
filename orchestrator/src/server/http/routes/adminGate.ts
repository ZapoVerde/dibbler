/**
 * @file orchestrator/src/server/http/routes/adminGate.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the admin authorization gate, as a route-handler wrapper
 * @description
 * `isAdminAuthorized` (httpUtils.ts) decides whether a request may administer the deployment. The
 * admin route fragments all used to spell out the same four lines — check, 401, return — once per
 * route, which made the gate the easiest thing to forget when adding a route and the hardest thing
 * to see when auditing which routes are gated.
 *
 * `withAdmin` makes the gate structural: a handler wrapped in it cannot run without passing, and a
 * route that is *not* wrapped is visibly ungated at the call site. The two Google OAuth callbacks
 * are the only ungated admin routes, and they say so where they are defined.
 *
 * The gate itself has two doors (httpUtils.ts's isAdminAuthorized): the static admin key, which is
 * always admin, and an Access identity resolving to a member flagged as admin. The member check is
 * wired here from deps rather than from the route, so every admin route gets it without repeating
 * the SQL.
 *
 * The 401 body is part of the contract — the Settings tab branches on it — so it stays verbatim.
 *
 * @api-declaration
 * withAdmin(run) — a RouteHandler that answers 401 before `run` when the caller is not admin
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads request headers, may write a 401, reads the admin flag)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, Postgres (the member's is_admin flag)]
 */

import { isAdminIn } from '../../../io/users.js';
import { isAdminAuthorized, sendJson } from '../../httpUtils.js';
import type { RouteHandler } from './route.js';

export function withAdmin(run: RouteHandler): RouteHandler {
  const gated: RouteHandler = async (req, res, deps) => {
    const authorized = await isAdminAuthorized(
      req,
      deps.adminApiKey,
      deps.accessIdentity,
      (userId) => deps.db.withSystemScope((session) => isAdminIn(session, userId)),
    );
    if (!authorized) {
      sendJson(res, 401, { error: 'missing or incorrect admin key' });
      return;
    }
    await run(req, res, deps);
  };
  // The wrapper's source is the gate, not the handler behind it. Keeping a reference to the inner
  // handler makes "which route actually owns this path" answerable from the composed registry —
  // the routing verification uses it, and so does anyone reading a stack from a wrapped handler.
  Object.defineProperty(gated, 'gatedHandler', { value: run });
  return gated;
}
