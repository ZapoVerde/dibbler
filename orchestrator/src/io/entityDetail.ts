/**
 * @file orchestrator/src/io/entityDetail.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — one entity's aliases, counts, recent events and monthly spend
 * @description
 * The detail read behind GET /v1/entities/:id and the get_entity tool. Bounds live here: recent
 * events stop at MAX_DETAIL_EVENTS and spend at MAX_SPEND_MONTHS. Monthly spend is grouped in the
 * household timezone passed by the caller, so an organisation page's bars line up with the days
 * the timeline shows.
 *
 * @api-declaration
 * getEntityDetail(session, opts) — the entity detail, or undefined when RLS makes it invisible
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from './postgres.js';
import {
  listEvents,
  MAX_DETAIL_EVENTS,
  MAX_SPEND_MONTHS,
  type EntityDetail,
  type EntitySummary,
  type EventKind,
  type SpendMonth,
} from './entities.js';

interface EntityDbRow {
  entity_id: string;
  kind: 'person' | 'organisation';
  canonical_name: string;
  sort_name: string | null;
  event_count: number | string;
  last_event_at: string | null;
  created_at: string;
  updated_at: string;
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

export async function getEntityDetail(
  session: DbSession,
  opts: { userId: string; entityId: string; timezone: string },
): Promise<EntityDetail | undefined> {
  const rows = await session.query<EntityDbRow>(
    `select e.entity_id, e.kind, e.canonical_name, e.sort_name,
            count(ev.event_id) as event_count,
            max(ev.occurred_at) as last_event_at,
            e.created_at, e.updated_at
       from entities e
       left join events ev
         on ev.subject_entity_id = e.entity_id and ev.user_id = e.user_id
      where e.user_id = $1 and e.entity_id = $2
      group by e.entity_id`,
    [opts.userId, opts.entityId],
  );
  if (!rows[0]) return undefined;

  const aliases = await session.query<{
    alias_id: string;
    alias_kind: 'email' | 'merchant_name' | 'name';
    alias_value: string;
    source: string;
    source_id: string | null;
    created_at: string;
  }>(
    `select alias_id, alias_kind, alias_value, source, source_id, created_at
       from entity_aliases
      where user_id = $1 and entity_id = $2
      order by alias_kind, alias_value`,
    [opts.userId, opts.entityId],
  );

  const counts = await session.query<{ kind: EventKind; count: number | string }>(
    `select kind, count(*) as count
       from events
      where user_id = $1 and subject_entity_id = $2
      group by kind
      order by kind`,
    [opts.userId, opts.entityId],
  );

  const entity = toEntitySummary(rows[0]);
  const events = await listEvents(session, {
    userId: opts.userId,
    entityId: opts.entityId,
    limit: MAX_DETAIL_EVENTS,
  });

  let spendByMonth: SpendMonth[] = [];
  if (entity.kind === 'organisation') {
    const spend = await session.query<{
      month: string;
      currency: string;
      total: string | number;
      count: number | string;
    }>(
      `select to_char(date_trunc('month', occurred_at at time zone $3), 'YYYY-MM') as month,
              coalesce(max(payload->>'currency'), 'AUD') as currency,
              coalesce(sum(coalesce(
                (payload->>'printed_total')::numeric,
                (payload->>'computed_sum')::numeric,
                0
              )), 0) as total,
              count(*) as count
         from events
        where user_id = $1 and subject_entity_id = $2 and kind = 'purchase'
        group by 1
        order by 1 desc
        limit $4`,
      [opts.userId, opts.entityId, opts.timezone, MAX_SPEND_MONTHS],
    );
    spendByMonth = spend.map((row) => ({
      month: row.month,
      currency: row.currency,
      total: Number(row.total ?? 0),
      count: Number(row.count ?? 0),
    }));
  }

  return {
    entity,
    aliases: aliases.map((row) => ({
      aliasId: row.alias_id,
      aliasKind: row.alias_kind,
      aliasValue: row.alias_value,
      source: row.source,
      sourceId: row.source_id,
      createdAt: row.created_at,
    })),
    eventCounts: counts.map((row) => ({ kind: row.kind, count: Number(row.count ?? 0) })),
    events,
    spendByMonth,
  };
}
