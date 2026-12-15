/**
 * @file orchestrator/src/server/eventRoutes.ts
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — authenticated HTTP routes for the events + entities spine
 * @description
 * Four user-scoped routes backed by the read queries in io/entities.ts and the projector in
 * io/eventProjection.ts. Authentication and the caller's userId are resolved by httpServer.ts
 * before these handlers run, so nothing here trusts a body or query string to say whose data it is
 * (docs/principles.md §4). Every list is bounded with clampListLimit; a malformed kind/date/id
 * is a 400 rather than a silently ignored filter.
 *
 * The detail route reads workspace_timezone live for the organisation spend-by-month grouping, so
 * the month boundaries match the same setting the timeline renders in.
 *
 * @api-declaration
 * handleEntityRoutes(req, res, deps, userId, url) — GET /v1/entities[/:id]
 * handleEventRoutes(req, res, deps, userId, url) — GET /v1/events, POST /v1/events/project
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes; HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { getEntityDetail } from '../io/entityDetail.js';
import { projectUserEvents } from '../io/eventProjection.js';
import type { ProjectionSource } from '../io/projectionSources.js';
import {
  clampListLimit,
  isEntityKind,
  isEventKind,
  listEntities,
  listEvents,
} from '../io/entities.js';
import { createOrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { PostgresClient } from '../io/postgres.js';
import { getWorkspaceTimezone } from './adminServer.js';

export interface EventRouteDeps {
  db: PostgresClient;
  /** The composed source list. Optional so a fixture can project core's sources without composing
   *  a plugin set; a real host always passes the boot-composed list, which is what makes an
   *  enabled package's source run on a manual POST as well as on the 5-minute tick. */
  projectionSources?: readonly ProjectionSource[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEARCH_CHARS = 200;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function parseInstant(value: string | null): string | null | undefined {
  if (value === null || value === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export async function handleEntityRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  deps: EventRouteDeps,
  userId: string,
  url: URL,
): Promise<void> {
  const path = url.pathname;

  if (req.method === 'GET' && path === '/v1/entities') {
    const kindParam = url.searchParams.get('kind');
    if (kindParam !== null && !isEntityKind(kindParam)) {
      sendJson(res, 400, { error: 'kind must be "person" or "organisation"' });
      return;
    }
    const search = (url.searchParams.get('search') ?? '').trim().slice(0, MAX_SEARCH_CHARS) || null;
    const limit = clampListLimit(url.searchParams.get('limit'));
    const entities = await deps.db.withUserScope(userId, (session) =>
      listEntities(session, { userId, kind: kindParam, search, limit }),
    );
    sendJson(res, 200, { entities });
    return;
  }

  const detail = path.match(/^\/v1\/entities\/([^/]+)$/);
  if (req.method === 'GET' && detail && UUID_RE.test(detail[1])) {
    const entityId = detail[1];
    const settings = createOrchestratorSettingsStore(deps.db);
    const timezone = await getWorkspaceTimezone(settings);
    const result = await deps.db.withUserScope(userId, (session) =>
      getEntityDetail(session, { userId, entityId, timezone }),
    );
    if (!result) {
      sendJson(res, 404, { error: 'entity not found' });
      return;
    }
    sendJson(res, 200, result);
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}

export async function handleEventRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  deps: EventRouteDeps,
  userId: string,
  url: URL,
): Promise<void> {
  const path = url.pathname;

  if (req.method === 'POST' && path === '/v1/events/project') {
    const counts = await projectUserEvents(deps.db, userId, deps.projectionSources);
    sendJson(res, 200, counts);
    return;
  }

  if (req.method === 'GET' && path === '/v1/events') {
    const entityId = url.searchParams.get('entity_id');
    if (entityId !== null && !UUID_RE.test(entityId)) {
      sendJson(res, 400, { error: 'entity_id must be a UUID' });
      return;
    }
    const kind = url.searchParams.get('kind');
    if (kind !== null && !isEventKind(kind)) {
      sendJson(res, 400, { error: 'kind must be email.received, calendar.event, or purchase' });
      return;
    }
    const from = parseInstant(url.searchParams.get('from'));
    const to = parseInstant(url.searchParams.get('to'));
    if (from === undefined || to === undefined) {
      sendJson(res, 400, { error: 'from/to must be ISO timestamps' });
      return;
    }
    const limit = clampListLimit(url.searchParams.get('limit'));
    const events = await deps.db.withUserScope(userId, (session) =>
      listEvents(session, { userId, entityId, kind, from, to, limit }),
    );
    sendJson(res, 200, { events });
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}
