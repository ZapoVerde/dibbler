/**
 * @file orchestrator/src/server/providerLimitsServer.ts
 * @stamp 2026-11-26
 * @architectural-role Orchestrator — the Usage page's Limits tab read route
 * @description
 * GET /v1/usage/limits answers "will I run out, and do I need to top something up?" for every AI
 * provider this deployment holds a key for. It is the sibling of /v1/usage and /v1/usage/tools, and
 * deliberately the only one that reaches upstreams: the other two read recorded rows and are true
 * the moment they return.
 *
 * Authorization is the same two-path check the other Usage routes use (Cloudflare Access identity,
 * then the member bearer key). The Limits report is deployment-wide by nature — there is one key per
 * deployment, not one per member — so it carries the same admin gate the deployment-wide usage report
 * carries; without it an ordinary member would read the workspace's provider balances.
 *
 * The cache itself lives in io/providerLimits/read.ts, because the admin credential write has to be
 * able to drop it and this module would then import the route's parent. This file only decides when
 * to ask for a reading and what to answer when the fresh read fails: the last good report, with its
 * own `generatedAt`, rather than an error page that hides the cards which did work.
 *
 * @api-declaration
 * handleProviderLimitsReport(req, res, deps) — admin-gated; authenticate, read (or reuse) the
 *   report, send it
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads Postgres and the providers, writes an HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres, the providers' APIs, the HTTP response]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAdminIn } from '../io/users.js';
import { log } from '../io/logger.js';
import { lastProviderLimitsReport, providerLimitsReport } from '../io/providerLimits/cache.js';
import type { HttpServerDeps } from './http/deps.js';
import { sendJson } from './httpUtils.js';

export async function handleProviderLimitsReport(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<void> {
  const userId = await authenticate(req, deps);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  // Deployment-wide, one key per deployment: same gate as the deployment-wide usage report, checked
  // independently of it so the two rules cannot drift in one direction.
  const allowed = await deps.db.withSystemScope((session) => isAdminIn(session, userId));
  if (!allowed) {
    sendJson(res, 403, { error: 'provider limits are limited to flagged members' });
    return;
  }

  try {
    sendJson(res, 200, await providerLimitsReport({ db: deps.db, credentials: deps.credentials }));
  } catch (err) {
    log.error('failed to load provider limits', err);
    const last = lastProviderLimitsReport();
    if (last !== null) {
      sendJson(res, 200, last);
      return;
    }
    sendJson(res, 500, { error: 'failed to load provider limits' });
  }
}

/** Access identity first, then the member bearer key — the same order /v1/usage uses. */
async function authenticate(req: IncomingMessage, deps: HttpServerDeps): Promise<string | undefined> {
  const accessJwt = req.headers['cf-access-jwt-assertion'];
  if (typeof accessJwt === 'string') {
    const userId = await deps.accessIdentity.userIdForAccessJwt(accessJwt);
    if (userId) return userId;
  }
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  return deps.apiKeys.userIdForKey(header.slice('Bearer '.length));
}
