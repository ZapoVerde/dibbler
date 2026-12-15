/**
 * @file orchestrator/src/server/usageServer.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — the Usage tab's one read route
 * @description
 * GET /v1/usage returns one UsageReport (io/usage.ts) for the authenticated caller and a day
 * range, optionally narrowed to one llm_calls.kind and optionally widened to the whole household.
 *
 * Personal scope is the default and is not gated: "what did I spend" is the same personal-data
 * shape as /v1/chats, and the route never accepts a user_id from the caller.
 * ?scope=household is a different question — "what did we all spend" — and is allowed only when
 * io/users.ts's isAdminIn says the caller is covered: an admin, or nobody is an admin yet.
 * Without that check the scope parameter would be a one-word bypass, so it is checked here and
 * nowhere implied: io/usage.ts's household branch trusts its caller to have done this.
 *
 * Note the flag is users.is_admin read directly (io/users.ts), not the route-level gate the
 * /v1/admin/* routes use — that gate also accepts the static admin key and, since 0097, asks the
 * same question for Access identities. Keeping this check independent means the Usage report's
 * scope rule stays exactly one thing however the admin gate is refactored.
 *
 * `llm_calls` is RLS-exempt, so io/usage.ts applies that scope explicitly in SQL; this file only
 * parses the range/kind/scope and turns a bad parameter into a 400 rather than a confusing empty
 * report, and a forbidden scope into a 403 rather than a silent downgrade.
 *
 * @api-declaration
 * handleUsageReport(req, res, deps) — authenticate, parse ?days=&kind=&scope=, send the report.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP response, Postgres reads via io/usage.ts + io/users.ts)
 *     state_ownership: []
 *     external_io:     [Postgres, the HTTP response]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpServerDeps } from './httpServer.js';
import { getWorkspaceTimezone } from './adminServer.js';
import { getUsageReport, USAGE_KINDS, type UsageKind, type UsageScope } from '../io/usage.js';
import { getToolUsageReport } from '../io/toolUsage.js';
import { isAdminIn } from '../io/users.js';
import { log } from '../io/logger.js';

const DEFAULT_DAYS = 30;
const MAX_DAYS = 365;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function parseDays(raw: string | null): number | null | undefined {
  if (raw === null) return DEFAULT_DAYS;
  if (raw === 'all' || raw === '0') return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_DAYS) return undefined;
  return value;
}

function parseKind(raw: string | null): UsageKind | null | undefined {
  if (raw === null || raw === '' || raw === 'all') return null;
  return (USAGE_KINDS as readonly string[]).includes(raw) ? (raw as UsageKind) : undefined;
}

function parseScope(raw: string | null): UsageScope | undefined {
  if (raw === null || raw === '' || raw === 'user') return 'user';
  return raw === 'household' ? 'household' : undefined;
}

export async function handleUsageReport(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<void> {
  const userId = await authenticate(req, deps);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  const url = new URL(req.url ?? '/v1/usage', 'http://placeholder');
  const days = parseDays(url.searchParams.get('days'));
  if (days === undefined) {
    sendJson(res, 400, { error: `days must be an integer 1..${MAX_DAYS}, or "all"` });
    return;
  }
  const kind = parseKind(url.searchParams.get('kind'));
  if (kind === undefined) {
    sendJson(res, 400, { error: `kind must be one of ${USAGE_KINDS.join(', ')}` });
    return;
  }
  const scope = parseScope(url.searchParams.get('scope'));
  if (scope === undefined) {
    sendJson(res, 400, { error: 'scope must be "user" or "household"' });
    return;
  }

  const to = new Date();
  const from = days === null
    ? new Date('1970-01-01T00:00:00.000Z')
    : new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

  try {
    const timezone = await getWorkspaceTimezone(deps.settings);
    if (scope === 'household') {
      // Checked before any report query runs, so an uncovered member gets a 403 rather than a
      // report they should not have. The flag is read on every request rather than cached at boot,
      // so a change takes effect on the next page load. This is a separate transaction from the
      // report's five reads on purpose: a change in the microseconds between them alters nothing
      // the caller could not already see a moment earlier, and holding one transaction across the
      // whole request would pin a pool connection for the report.
      const allowed = await deps.db.withSystemScope((session) => isAdminIn(session, userId));
      if (!allowed) {
        sendJson(res, 403, { error: 'deployment-wide usage is limited to flagged members' });
        return;
      }
    }
    const report = await getUsageReport(deps.db, {
      subject: scope === 'household' ? { kind: 'household' } : { kind: 'user', userId },
      days,
      from,
      to,
      timezone,
      ...(kind ? { kind } : {}),
    });
    sendJson(res, 200, report);
  } catch (err) {
    log.error('failed to load usage report', err);
    sendJson(res, 500, { error: 'failed to load usage report' });
  }
}

/** GET /v1/usage/tools — the same scope/range rules as the LLM report, over tool_calls instead of
 *  llm_calls. Kept as a sibling handler so the two reports never share a query shape by accident. */
export async function handleToolUsageReport(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<void> {
  const userId = await authenticate(req, deps);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  const url = new URL(req.url ?? '/v1/usage/tools', 'http://placeholder');
  const days = parseDays(url.searchParams.get('days'));
  if (days === undefined) {
    sendJson(res, 400, { error: `days must be an integer 1..${MAX_DAYS}, or "all"` });
    return;
  }
  const scope = parseScope(url.searchParams.get('scope'));
  if (scope === undefined) {
    sendJson(res, 400, { error: 'scope must be "user" or "household"' });
    return;
  }

  const to = new Date();
  const from = days === null
    ? new Date('1970-01-01T00:00:00.000Z')
    : new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

  try {
    if (scope === 'household') {
      const allowed = await deps.db.withSystemScope((session) => isAdminIn(session, userId));
      if (!allowed) {
        sendJson(res, 403, { error: 'deployment-wide usage is limited to flagged members' });
        return;
      }
    }
    const timezone = await getWorkspaceTimezone(deps.settings);
    const report = await getToolUsageReport(deps.db, {
      subject: scope === 'household' ? { kind: 'household' } : { kind: 'user', userId },
      days,
      from,
      to,
      timezone,
    });
    sendJson(res, 200, report);
  } catch (err) {
    log.error('failed to load tool usage report', err);
    sendJson(res, 500, { error: 'failed to load tool usage report' });
  }
}

/** Same two-path authentication /v1/chat/completions uses: Cloudflare Access identity first, then
 *  the static per-member bearer key. Duplicated here rather than exported from httpServer.ts so
 *  that module's only role stays request routing; the logic is small and must not drift. */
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
