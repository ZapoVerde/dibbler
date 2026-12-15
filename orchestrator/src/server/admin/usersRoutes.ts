/**
 * @file orchestrator/src/server/admin/usersRoutes.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the admin user routes
 * @description
 * The Users tab's whole server surface, re-exported from the modules that now own it:
 *
 *   GET    /v1/admin/users              every member (never the system row)
 *   POST   /v1/admin/users              create { name, email?, isAdmin?, privateSections? }
 *   POST   /v1/admin/users/:id          partial patch { name?, email?, isAdmin?, privateSections? }
 *   DELETE /v1/admin/users/:id/access   revoke the Access mapping (the row and its data stay)
 *   GET    /v1/admin/access-sync        the desired-vs-Cloudflare diff, never writes
 *   POST   /v1/admin/access-sync        apply that diff
 *   GET    /v1/admin/access-config      the three Cloudflare selectors + whether a token is set
 *   POST   /v1/admin/access-config      save those selectors (the token goes through /credentials)
 *
 * Gated by the route-level admin check in adminGate.ts (the static admin key, or an Access
 * identity resolving to a member with users.is_admin) — deliberately not by is_admin alone, so the
 * static operator key can always reach this panel and repair a misconfigured flag or policy.
 *
 * This file holds no behaviour. It exists so http/routes/adminCoreRoutes.ts keeps importing the
 * same path and names after the split, which ran along the role fault line the preamble implied:
 *
 *   usersParsing.ts              Pure Function — body parsers, normaliseEmail, describeMembers
 *   usersRoutes/members.ts       IO Wrapper — list/create/update/revoke
 *   usersRoutes/accessSync.ts    IO Wrapper — the desired-vs-Cloudflare diff and its apply
 *   usersRoutes/accessConfig.ts  IO Wrapper — the three selectors the sync reads
 *
 * The design notes that used to sit here moved with the code they describe: revocation-never-
 * deletion and "adding an email does not grant access" to members.ts; the deliberate two-step push
 * and the lockout guard to accessSync.ts; the selector-vs-secret split to accessConfig.ts.
 *
 * @api-declaration
 * handleAdminUsersList(res, deps) — GET /v1/admin/users
 * handleAdminUserCreate(req, res, deps) — POST /v1/admin/users
 * handleAdminUserUpdate(req, res, deps, userId) — POST /v1/admin/users/:id
 * handleAdminUserRevokeAccess(res, deps, userId) — DELETE /v1/admin/users/:id/access
 * handleAdminAccessSyncGet(res, deps) — GET /v1/admin/access-sync
 * handleAdminAccessSyncApply(req, res, deps) — POST /v1/admin/access-sync
 * handleAdminAccessConfigGet(res, deps) — GET /v1/admin/access-config
 * handleAdminAccessConfigSet(req, res, deps) — POST /v1/admin/access-config
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  handleAdminUsersList,
  handleAdminUserCreate,
  handleAdminUserUpdate,
  handleAdminUserRevokeAccess,
} from './usersRoutes/members.js';
export {
  handleAdminAccessSyncGet,
  handleAdminAccessSyncApply,
} from './usersRoutes/accessSync.js';
export {
  handleAdminAccessConfigGet,
  handleAdminAccessConfigSet,
} from './usersRoutes/accessConfig.js';
