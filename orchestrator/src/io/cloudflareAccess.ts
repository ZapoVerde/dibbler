/**
 * @file orchestrator/src/io/cloudflareAccess.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the Cloudflare Access modules
 * @description
 * Keeps the Cloudflare Access application in step with Dibbler's own member list
 * (db/migrations/0097_user_admin_email.sql). Cloudflare is the real authentication gate — it
 * verifies the Google login before a request ever reaches this container — so the Access policy's
 * email allowlist and `users.email` are two views of one fact.
 *
 * This file used to be that whole module. It is now a façade: the public shapes live in
 * io/cloudflareAccess/types.ts, the classification/diff/PUT-body decisions in model.ts, and the
 * REST reads and writes in client.ts. Callers import this path, so it re-exports exactly the names
 * the pre-split file exported and nothing else; importers never learned where the behaviour moved.
 *
 * The split is along the line that matters. A policy PUT replaces the whole policy and Dibbler
 * itself sits behind that same application, so a bug can deny every member, including the admin
 * trying to fix it. The part that decides whether a sync is safe — what a rule is, what a push
 * would add or remove, and whether it would leave the allowlist empty — is pure and can be
 * reasoned about without a Cloudflare account; only client.ts touches the edge, and it reads a
 * policy back rather than trusting an echoed body.
 *
 * A re-export is pure: this file names the modules that call api.cloudflare.com, it does not call
 * it. Labelling it an IO Wrapper would credit it with behaviour it does not have.
 *
 * @api-declaration
 * AccessPolicySnapshot — { policyId, name, rules, raw } as read from Cloudflare
 * AccessSyncPlan — { manageable, reason, add, remove, unchanged, emails }
 * describeAccessRule(rule) — pure; classifies one include entry
 * snapshotEmails(snapshot) — pure; the explicit email addresses in a snapshot
 * planAccessSync(desiredEmails, snapshot) — pure; what a push would add/remove, or why it can't
 * planWouldLockEveryoneOut(plan, snapshot) — pure; true when applying would empty the allowlist
 * createCloudflareAccessClient({accountId, appId, policyId, token}) -> CloudflareAccessClient
 *   .readPolicy() -> Promise<AccessPolicySnapshot>
 *   .writeEmails(emails, snapshot) -> Promise<AccessPolicySnapshot> — PUT, then re-read
 * AccessRuleKind, AccessRule, CloudflareAccessConfig, CloudflareAccessClient — re-exported from types.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  describeAccessRule,
  planAccessSync,
  planWouldLockEveryoneOut,
  snapshotEmails,
} from './cloudflareAccess/model.js';
export { createCloudflareAccessClient } from './cloudflareAccess/client.js';
export type {
  AccessPolicySnapshot,
  AccessRule,
  AccessRuleKind,
  AccessSyncPlan,
  CloudflareAccessClient,
  CloudflareAccessConfig,
} from './cloudflareAccess/types.js';
