/**
 * @file orchestrator/src/server/admin/usersRoutes/accessSync.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the Cloudflare Access sync handlers and their helpers
 * @description
 * The explicit two-step that reconciles the members' emails with the Cloudflare Access policy:
 *
 *   GET  /v1/admin/access-sync   the desired-vs-Cloudflare diff, never writes
 *   POST /v1/admin/access-sync   apply that diff
 *
 * The push is a visible GET-then-POST rather than a side effect of saving a member. A policy PUT
 * replaces the whole policy on an application Dibbler itself sits behind, so the destructive step
 * should be deliberate. The POST re-reads the members table rather than trusting the browser, and
 * refuses to empty the allowlist (that would lock every member, including whoever would sign in to
 * fix it).
 *
 * It reads its three selectors and the API token live on every call so entering them takes effect
 * without a restart. Unconfigured is a normal state, not an error: the GET answers 200 with the
 * desired set and no diff so the panel can explain what is missing.
 *
 * @api-declaration
 * handleAdminAccessSyncGet(res, deps) — GET /v1/admin/access-sync; 200 always, 502 if Cloudflare
 *   could not be read
 * handleAdminAccessSyncApply(req, res, deps) — POST /v1/admin/access-sync; 409 when unconfigured,
 *   unmanageable, or the change would lock everyone out; 502 if the write failed
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres for the desired set, Cloudflare API for the policy)
 *     state_ownership: []
 *     external_io:     [Postgres, Cloudflare API]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createCloudflareAccessClient,
  planAccessSync,
  planWouldLockEveryoneOut,
  type AccessSyncPlan,
  type CloudflareAccessClient,
} from '../../../io/cloudflareAccess.js';
import { log } from '../../../io/logger.js';
import { createUserAdminStore } from '../../../io/users.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../../httpUtils.js';
import type { AdminRouteDeps } from '../deps.js';

interface AccessSyncConfig {
  client: CloudflareAccessClient | null;
  /** Why no client could be built, when it is null. */
  missing: string;
}

/** Resolves the three selectors from orchestrator_settings and the token from the encrypted
 *  credential store. Returns a null client plus a reason rather than throwing: the panel must
 *  still render the member list when the integration is unconfigured. */
async function resolveAccessSyncConfig(deps: AdminRouteDeps): Promise<AccessSyncConfig> {
  const [accountId, appId, policyId, token] = await Promise.all([
    deps.settings.get('cloudflare_account_id'),
    deps.settings.get('cloudflare_access_app_id'),
    deps.settings.get('cloudflare_access_policy_id'),
    deps.credentials.resolve('cloudflare_access_api_token', undefined),
  ]);
  const missing: string[] = [];
  if (!accountId) missing.push('account id');
  if (!appId) missing.push('access application id');
  if (!policyId) missing.push('access policy id');
  if (!token) missing.push('API token');
  if (missing.length > 0) {
    return { client: null, missing: `Cloudflare Access sync is not configured — missing ${missing.join(', ')}.` };
  }
  return {
    client: createCloudflareAccessClient({
      accountId: accountId!,
      appId: appId!,
      policyId: policyId!,
      token: token!,
    }),
    missing: '',
  };
}

/** The desired set is the members' emails. A member with no email contributes nothing: they are
 *  not an Access identity. */
async function desiredEmails(deps: AdminRouteDeps): Promise<string[]> {
  const users = await createUserAdminStore(deps.db, deps.memberOpsDb).list();
  return users.map((user) => user.email).filter((email): email is string => Boolean(email));
}

function syncPayload(plan: AccessSyncPlan, configured: boolean, missing: string) {
  return {
    configured,
    manageable: plan.manageable,
    reason: plan.reason || missing,
    add: plan.add,
    remove: plan.remove,
    unchanged: plan.unchanged,
    emails: plan.emails,
  };
}

export async function handleAdminAccessSyncGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const config = await resolveAccessSyncConfig(deps);
  if (!config.client) {
    // Unconfigured is a normal state, not an error: the panel needs to render the member list and
    // explain what is missing, so this answers 200 with the desired set and no diff at all.
    const emails = (await desiredEmails(deps)).map((email) => email.toLowerCase()).sort();
    sendJson(res, 200, {
      configured: false,
      manageable: false,
      reason: config.missing,
      add: [],
      remove: [],
      unchanged: [],
      emails,
    });
    return;
  }

  try {
    const [desired, snapshot] = await Promise.all([desiredEmails(deps), config.client.readPolicy()]);
    const plan = planAccessSync(desired, snapshot);
    sendJson(res, 200, syncPayload(plan, true, ''));
  } catch (err) {
    log.error('failed to read the Cloudflare Access policy', err);
    sendJson(res, 502, { error: 'could not read the Cloudflare Access policy — nothing was changed' });
  }
}

export async function handleAdminAccessSyncApply(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const config = await resolveAccessSyncConfig(deps);
  if (!config.client) {
    sendJson(res, 409, { error: config.missing });
    return;
  }

  // The body is optional and only ever a confirmation: the desired set is always read fresh from
  // the members table so a stale browser cannot push an address that was just removed.
  try {
    await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const store = createUserAdminStore(deps.db, deps.memberOpsDb);
  try {
    const [users, snapshot] = await Promise.all([store.list(), config.client.readPolicy()]);
    const desired = users.map((user) => user.email).filter((email): email is string => Boolean(email));
    const plan = planAccessSync(desired, snapshot);

    if (!plan.manageable) {
      // Refuse rather than half-apply: a domain/group include means changing this list cannot
      // change who Cloudflare admits, so a "success" here would be a lie.
      sendJson(res, 409, { error: plan.reason });
      return;
    }
    // Lockout guard. Emptying the allowlist denies every member at the edge — including whoever
    // would sign in to fix it. The static admin key still reaches this server over loopback, but
    // that requires shell access, so this is refused unless someone deliberately does it in the
    // Cloudflare dashboard.
    if (planWouldLockEveryoneOut(plan, snapshot)) {
      sendJson(res, 409, {
        error:
          'Refusing to remove every address from the Access policy — that would lock every member out of '
          + 'Dibbler, including this panel. Give at least one member an email first.',
      });
      return;
    }
    if (plan.add.length === 0 && plan.remove.length === 0) {
      sendJson(res, 200, { ...syncPayload(plan, true, ''), applied: false, synced: 0 });
      return;
    }

    const updated = await config.client.writeEmails(plan.emails, snapshot);
    const syncedAt = new Date().toISOString();
    // Record the push per member so the table can show a stale marker after a later manual edit.
    const remaining = new Set(updated.rules.filter((rule) => rule.kind === 'email').map((rule) => rule.value));
    await Promise.all(
      users
        .filter((user) => user.email)
        .map((user) => store.markEmailSynced(user.userId, remaining.has(user.email!.toLowerCase()) ? syncedAt : null)),
    );

    const after = planAccessSync(desired, updated);
    sendJson(res, 200, {
      ...syncPayload(after, true, ''),
      applied: true,
      synced: plan.add.length + plan.remove.length,
    });
  } catch (err) {
    log.error('failed to update the Cloudflare Access policy', err);
    sendJson(res, 502, { error: 'the Cloudflare Access policy update failed — check the orchestrator log; nothing was saved locally' });
  }
}
