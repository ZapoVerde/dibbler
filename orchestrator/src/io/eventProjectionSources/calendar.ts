/**
 * @file orchestrator/src/io/eventProjectionSources/calendar.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — calendar rows into the projection
 * @description
 * projectCalendar and its prune helper, split out of io/eventProjectionSources.ts. Reads one
 * user's calendar_events in start order and upserts a `calendar.event` per row. Calendar has no
 * attendee email, so its events keep subject_entity_id null; assigned members are capped at
 * MAX_ASSIGNED_MEMBERS before they enter the payload. The ICS sync prunes stale occurrences, so
 * the projector prunes its own derived events afterwards; the spine mirrors today's sources
 * rather than accumulating rows no source explains. It never updates or deletes source rows.
 *
 * @api-declaration
 * projectCalendar(session, userId) — calendar.event rows, deliberately with no subject
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads from sources, writes projection tables)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '../postgres.js';
import {
  boundPayloadText,
  upsertEvent,
  ZERO_COUNTS,
  type ProjectionCounts,
} from '../eventProjectionStore.js';

const MAX_ASSIGNED_MEMBERS = 50;

interface CalendarSourceRow {
  source: string;
  external_id: string;
  title: string;
  start_time: string;
  end_time: string;
  location: string | null;
  all_day: boolean;
  assigned_members: string[] | null;
}

export async function projectCalendar(session: DbSession, userId: string): Promise<ProjectionCounts> {
  const rows = await session.query<CalendarSourceRow>(
    `select source, external_id, title, start_time, end_time, location, all_day, assigned_members
       from calendar_events
      where user_id = $1
      order by start_time, source, external_id`,
    [userId],
  );
  const counts = { ...ZERO_COUNTS };
  for (const row of rows) {
    await upsertEvent(session, userId, {
      kind: 'calendar.event',
      occurredAt: row.start_time,
      subjectEntityId: null,
      source: 'calendar',
      sourceId: `${row.source}:${row.external_id}`,
      title: row.title,
      payload: {
        end_time: row.end_time,
        location: boundPayloadText(row.location),
        all_day: Boolean(row.all_day),
        assigned_members: (row.assigned_members ?? []).slice(0, MAX_ASSIGNED_MEMBERS),
      },
    });
    counts.events += 1;
  }
  await pruneStaleCalendarEvents(session, userId);
  return counts;
}

/**
 * Remove projected calendar events whose source row no longer exists. The projection is a mirror,
 * not an append-only log: `calendar_events` is pruned by the ICS sync when a feed drops an
 * occurrence. Without this pass those events stay visible forever, which the live verify-entities
 * check catches as `events > source rows`.
 *
 * The helper uses NOT EXISTS against the source table inside the caller's user-scoped
 * transaction, so it sees exactly the rows the projector just read and is a no-op when nothing
 * is stale. It runs after the upsert loop; a just-written event always has a matching source row.
 */
async function pruneStaleCalendarEvents(session: DbSession, userId: string): Promise<void> {
  await session.query(
    `delete from events ev
      where ev.user_id = $1
        and ev.source = 'calendar'
        and not exists (
          select 1
            from calendar_events c
           where c.user_id = ev.user_id
             and (c.source || ':' || c.external_id) = ev.source_id
        )`,
    [userId],
  );
}
