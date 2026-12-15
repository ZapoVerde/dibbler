/**
 * @file orchestrator/src/server/admin/usersRoutes/accessConfig.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the Cloudflare Access selector configuration handlers
 * @description
 * The three Cloudflare Access ids the sync needs, as the panel sees them:
 *
 *   GET  /v1/admin/access-config   the three selectors + whether a token is set
 *   POST /v1/admin/access-config   save those selectors (the token goes through /credentials)
 *
 * The three ids are selectors, not secrets, so they are plain settings the panel can read back
 * (principles.md §12/§13). The API token is a secret and is written through the ordinary
 * POST /v1/admin/credentials route instead — it appears in the Household tab's credential table
 * as `cloudflare_access_api_token` and is never readable again once set.
 *
 * Read live on every sync call rather than captured at boot, so entering them takes effect
 * immediately with no restart. Body shape validation lives in usersParsing.ts.
 *
 * @api-declaration
 * handleAdminAccessConfigGet(res, deps) — GET /v1/admin/access-config
 * handleAdminAccessConfigSet(req, res, deps) — POST /v1/admin/access-config
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads/writes orchestrator settings and lists credentials)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJsonBody, sendBodyReadError, sendJson } from '../../httpUtils.js';
import type { AdminRouteDeps } from '../deps.js';
import { parseAccessConfigBody } from '../usersParsing.js';

export async function handleAdminAccessConfigGet(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [accountId, appId, policyId, token] = await Promise.all([
    deps.settings.get('cloudflare_account_id'),
    deps.settings.get('cloudflare_access_app_id'),
    deps.settings.get('cloudflare_access_policy_id'),
    deps.credentials.list(),
  ]);
  sendJson(res, 200, {
    accountId: accountId ?? '',
    appId: appId ?? '',
    policyId: policyId ?? '',
    tokenConfigured: token.find((row) => row.name === 'cloudflare_access_api_token')?.configured === true,
  });
}

export async function handleAdminAccessConfigSet(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const body = parseAccessConfigBody(raw);
  if (!body) {
    sendJson(res, 400, { error: 'expected at least one of { accountId?, appId?, policyId? }' });
    return;
  }
  const writes: Promise<void>[] = [];
  if (body.accountId !== undefined) writes.push(deps.settings.set('cloudflare_account_id', body.accountId));
  if (body.appId !== undefined) writes.push(deps.settings.set('cloudflare_access_app_id', body.appId));
  if (body.policyId !== undefined) writes.push(deps.settings.set('cloudflare_access_policy_id', body.policyId));
  await Promise.all(writes);
  // No restart: resolveAccessSyncConfig reads all three live on every sync.
  sendJson(res, 200, { status: 'saved' });
}
