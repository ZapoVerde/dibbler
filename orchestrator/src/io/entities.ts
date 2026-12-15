/**
 * @file orchestrator/src/io/entities.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — bounded read queries for entities, aliases and events
 * @description
 * The read side of the events + entities spine. Every function takes an already-scoped DbSession
 * plus the caller's userId, so both the HTTP routes (db.withUserScope) and the read-only tools
 * (ctx.db) share exactly one query shape. Bounds are enforced here, not left to callers: lists cap
 * at 200, an entity's recent events at 100, and its monthly spend at 24 months.
 *
 * Ordering is reverse-chronological by occurred_at with event_id as a stable tie-break. Nothing
 * here derives meaning or calls a model; it shapes rows for display (docs/principles.md §1, §2).
 *
 * @api-declaration
 * listEntities(session, opts) — entity summaries with event count / last event
 * listEvents(session, opts) — bounded, optionally filtered events
 * (getEntityDetail lives in entityDetail.ts, on top of these same bounds and shapes.)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from './postgres.js';

export type EntityKind = 'person' | 'organisation';
export type EventKind = 'email.received' | 'calendar.event' | 'purchase';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;
export const MAX_DETAIL_EVENTS = 100;
export const MAX_SPEND_MONTHS = 24;

export interface EntitySummary {
  entityId: string;
  kind: EntityKind;
  canonicalName: string;
  sortName: string | null;
  eventCount: number;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntityAlias {
  aliasId: string;
  aliasKind: 'email' | 'merchant_name' | 'name';
  aliasValue: string;
  source: string;
  sourceId: string | null;
  createdAt: string;
}

export interface EventRecord {
  eventId: string;
  kind: EventKind;
  occurredAt: string;
  subjectEntityId: string | null;
  source: string;
  sourceId: string;
  title: string;
  summary: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface EventKindCount {
  kind: EventKind;
  count: number;
}

export interface SpendMonth {
  month: string;
  currency: string;
  total: number;
  count: number;
}

export interface EntityDetail {
  entity: EntitySummary;
  aliases: EntityAlias[];
  eventCounts: EventKindCount[];
  events: EventRecord[];
  spendByMonth: SpendMonth[];
}

interface EntityDbRow {
  entity_id: string;
  kind: EntityKind;
  canonical_name: string;
  sort_name: string | null;
  event_count: number | string;
  last_event_at: string | null;
  created_at: string;
  updated_at: string;
}

interface EventDbRow {
  event_id: string;
  kind: EventKind;
  occurred_at: string;
  subject_entity_id: string | null;
  source: string;
  source_id: string;
  title: string;
  summary: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export function clampListLimit(raw: unknown): number {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_LIST_LIMIT;
  return Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(parsed)));
}

export function isEntityKind(value: unknown): value is EntityKind {
  return value === 'person' || value === 'organisation';
}

export function isEventKind(value: unknown): value is EventKind {
  return value === 'email.received' || value === 'calendar.event' || value === 'purchase';
}

function toEntitySummary(row: EntityDbRow): EntitySummary {
  return {
    entityId: row.entity_id,
    kind: row.kind,
    canonicalName: row.canonical_name,
    sortName: row.sort_name,
    eventCount: Number(row.event_count ?? 0),
    lastEventAt: row.last_event_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toEventRecord(row: EventDbRow): EventRecord {
  return {
    eventId: row.event_id,
    kind: row.kind,
    occurredAt: row.occurred_at,
    subjectEntityId: row.subject_entity_id,
    source: row.source,
    sourceId: row.source_id,
    title: row.title,
    summary: row.summary,
    payload: row.payload ?? {},
    createdAt: row.created_at,
  };
}

const ENTITY_SUMMARY_SELECT = `
  select e.entity_id, e.kind, e.canonical_name, e.sort_name,
         count(ev.event_id) as event_count,
         max(ev.occurred_at) as last_event_at,
         e.created_at, e.updated_at
    from entities e
    left join events ev
      on ev.subject_entity_id = e.entity_id and ev.user_id = e.user_id`;

export async function listEntities(
  session: DbSession,
  opts: { userId: string; kind?: EntityKind | null; search?: string | null; limit: number },
): Promise<EntitySummary[]> {
  const rows = await session.query<EntityDbRow>(
    `${ENTITY_SUMMARY_SELECT}
     where e.user_id = $1
       and ($2::text is null or e.kind = $2)
       and (
         $3::text is null
         or e.canonical_name ilike '%' || $3 || '%'
         or exists (
           select 1 from entity_aliases a
            where a.entity_id = e.entity_id and a.alias_value ilike '%' || $3 || '%'
         )
       )
     group by e.entity_id
     order by coalesce(max(ev.occurred_at), e.created_at) desc, e.canonical_name
     limit $4`,
    [opts.userId, opts.kind ?? null, opts.search ?? null, opts.limit],
  );
  return rows.map(toEntitySummary);
}

export async function listEvents(
  session: DbSession,
  opts: {
    userId: string;
    entityId?: string | null;
    kind?: EventKind | null;
    from?: string | null;
    to?: string | null;
    limit: number;
  },
): Promise<EventRecord[]> {
  const rows = await session.query<EventDbRow>(
    `select event_id, kind, occurred_at, subject_entity_id, source, source_id,
            title, summary, payload, created_at
       from events
      where user_id = $1
        and ($2::uuid is null or subject_entity_id = $2)
        and ($3::text is null or kind = $3)
        and ($4::timestamptz is null or occurred_at >= $4)
        and ($5::timestamptz is null or occurred_at <= $5)
      order by occurred_at desc, event_id desc
      limit $6`,
    [
      opts.userId,
      opts.entityId ?? null,
      opts.kind ?? null,
      opts.from ?? null,
      opts.to ?? null,
      opts.limit,
    ],
  );
  return rows.map(toEventRecord);
}


