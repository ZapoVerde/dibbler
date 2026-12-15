/**
 * @file frontend/src/api/types/adminUsers.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written household-member and Cloudflare Access shapes
 * @description
 * The wire shapes for the admin users and Cloudflare Access tabs: a workspace member, the
 * member list with the open-until-configured bootstrap flag, the Access selectors (the token
 * itself is never readable back) and the desired-vs-Cloudflare diff. `manageable` is false
 * when the policy includes a domain or group rule, because then changing this list cannot
 * change who Cloudflare admits.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * UserSummary — one member with their admin role, private-sections flag and Access sync time
 * UserList — the members plus openUntilConfigured
 * AccessConfig — the Access account/app/policy ids and whether a token is stored
 * AccessSyncReport — the desired-vs-Cloudflare add/remove/unchanged diff
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** A workspace member (db/migrations/0097_user_admin_email.sql). `email` is the verified Cloudflare
 *  Access identity — it grants nothing on its own, since Cloudflare must also admit the address.
 *  `isAdmin` is the admin role (may administer the deployment and see deployment-wide usage);
 *  `privateSections` is the independent Urge/Quotes visibility flag; `accessSyncedAt` is when the
 *  address was last confirmed present in the Cloudflare policy, null when never pushed. */
export interface UserSummary {
  userId: string;
  name: string;
  email: string | null;
  isAdmin: boolean;
  privateSections: boolean;
  accessSyncedAt: string | null;
}

/** GET /v1/admin/users — the members plus whether administration is restricted yet. While nobody
 *  is flagged every member is an admin (the open-until-configured bootstrap rule). */
export interface UserList {
  users: UserSummary[];
  openUntilConfigured: boolean;
}

/** GET /v1/admin/access-config — the three Cloudflare Access selectors plus whether an API token is
 *  stored. The token itself is never readable back (principles.md §12); it is set through the
 *  ordinary credential rotation route. */
export interface AccessConfig {
  accountId: string;
  appId: string;
  policyId: string;
  tokenConfigured: boolean;
}

/** GET/POST /v1/admin/access-sync — the desired-vs-Cloudflare diff. `manageable` is false when the
 *  policy includes a domain or group rule, in which case changing this list cannot change who
 *  Cloudflare admits and `reason` says so. */
export interface AccessSyncReport {
  configured: boolean;
  manageable: boolean;
  reason: string;
  add: string[];
  remove: string[];
  unchanged: string[];
  emails: string[];
  applied?: boolean;
  synced?: number;
}
