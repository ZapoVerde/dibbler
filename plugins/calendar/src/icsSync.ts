/**
 * @file plugins/calendar/src/icsSync.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — background ICS polling for the deployment calendar (docs/spec.md §6.7)
 * @description
 * Internal scheduled poll, not an HTTP route — the orchestrator accepts zero unauthenticated
 * inbound traffic (docs/spec.md §6.4 Correction 6), so this mirrors plugins/lists'
 * notionReconcile.ts poll shape rather than a webhook receiver. Cadence is minutes, not seconds
 * (unlike Notion's ~30s reconcile): ICS feeds publish on Cozi/Outlook's own schedule regardless of
 * how often this polls, and an install calendar doesn't need near-real-time.
 *
 * Recurring events (RRULE) are expanded via node-ical's own expandRecurringEvent(), which already
 * applies RECURRENCE-ID overrides and EXDATE exclusions — a single moved/cancelled occurrence of a
 * recurring event is handled by the library, not re-derived here. One calendar_events row per
 * occurrence, external_id disambiguated by that occurrence's own start time.
 *
 * Each feed is fetched/parsed/upserted independently and best-effort, same isolation as
 * notionReconcile.ts's per-page transactions: a Cozi failure never blocks Outlook, and one bad
 * event within a feed never blocks the rest of that feed.
 *
 * A feed only ever used to upsert, which leaves every occurrence the publisher later dropped — a
 * cancelled one-off, or a whole recurring series renamed or deleted in Cozi — permanently in
 * calendar_events with nothing to reconcile it against. Those "ghost" rows kept surfacing on the
 * workspace's Today panel and week view indefinitely. syncFeedOnce therefore prunes, after a
 * fully successful pass: every row for this source+owner that this pass did not emit, inside the
 * span the feed is authoritative over. A prune is the one irreversible write here, so it only
 * runs when all of these hold:
 *
 *   - The fetch returned OK and the body parsed (both happen before any of this).
 *   - The pass emitted at least one event. Zero parsed events from a working endpoint is far more
 *     likely an HTML error page or a broken export than a genuinely empty household calendar, and
 *     deleting everything on that reading would be exactly the wrong response.
 *   - Every upsert succeeded. A partially-written pass says nothing about what the feed no longer
 *     contains, so it skips the prune rather than guessing.
 *   - The candidate row has not already ended (end_time >= passStart) and starts inside the
 *     expansion window (start_time < passStart + EXPANSION_WINDOW_DAYS). Those are the exact
 *     mirrors of the two parse-time skips below, so a row whose absence is explained by *when it
 *     is* rather than by the publisher is never a candidate: an already-finished event is skipped
 *     because it is over, and an RRULE occurrence past the horizon is absent because it was never
 *     expanded. Deleting either would erase a record instead of reconciling one.
 *   - The row is one this feed could have produced at all, which `source = $2` already guarantees:
 *     a native or Google row is out of reach by source alone.
 *
 * "Emitted by this pass" is detected with updated_at, which the upsert already refreshes: the
 * pass marker is taken from Postgres's own clock in a scoped query before the first write, so a
 * row is stale iff `updated_at < passStart` under the same clock that stamped it — no Node/DB
 * clock skew, and no migration for a sync-marker column.
 *
 * @api-declaration
 * syncFeedOnce(db, ownerUserId, feed, shouldMask) — fetches+parses+upserts one feed, then prunes
 *   occurrences the feed no longer contains; exported for deterministic verification (same
 *   reasoning as notionReconcile.ts's reconcileOnce)
 * resolvePruneBounds(passStart) — the [notBefore, windowEnd) span a pass is allowed to prune within
 * syncAllFeedsOnce(db, config) — runs every configured feed once
 * startIcsSyncLoop(db, resolveConfig, intervalMs) — resolves the current config on every tick so a
 *   Settings save applies without a restart; runs an immediate sync, then returns the interval
 *   handle (unref'd so it never keeps the process alive on its own)
 *
 * @contract
 *   assertions:
 *     purity:          impure (network fetch, Postgres IO, owns a timer)
 *     state_ownership: [the setInterval timer it starts]
 *     external_io:     [whichever ICS URL it's given, Postgres (via PostgresClient)]
 */

import { expandRecurringEvent, parseICS } from 'node-ical';
import type { ParameterValue, VEvent } from 'node-ical';
import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import type { PostgresClient } from '@dibbler/orchestrator/postgres';
import { applyPrivacyMask, type ParsedIcsEvent } from './parseWorkEvent.js';

const EXPANSION_WINDOW_DAYS = 90;

export type IcsSource = 'cozi' | 'outlook';

export interface IcsFeedConfig {
  source: IcsSource;
  url: string;
}

export interface IcsSyncConfig {
  ownerUserId: string;
  feeds: IcsFeedConfig[];
  maskWorkCalendar: boolean;
}

function textValue(value: ParameterValue<string> | undefined): string | null {
  if (value === undefined) return null;
  return typeof value === 'string' ? value : value.val;
}

function toParsedEvents(icsText: string, windowStart: Date, windowEnd: Date): ParsedIcsEvent[] {
  const parsed = parseICS(icsText);
  const events: ParsedIcsEvent[] = [];

  for (const component of Object.values(parsed)) {
    if (!component || (component as { type?: string }).type !== 'VEVENT') continue;
    const vevent = component as VEvent;
    if (!vevent.uid || !vevent.start) continue;

    if (vevent.rrule) {
      const instances = expandRecurringEvent(vevent, { from: windowStart, to: windowEnd });
      for (const instance of instances) {
        events.push({
          externalId: `${vevent.uid}::${instance.start.toISOString()}`,
          title: textValue(instance.summary) ?? '(untitled event)',
          description: textValue(instance.event.description),
          location: textValue(instance.event.location),
          startTime: instance.start.toISOString(),
          endTime: instance.end.toISOString(),
          allDay: instance.isFullDay,
        });
      }
      continue;
    }

    if (!vevent.end || vevent.end < windowStart) continue; // a one-off event fully in the past — it never recurs into range
    events.push({
      externalId: vevent.uid,
      title: textValue(vevent.summary) ?? '(untitled event)',
      description: textValue(vevent.description),
      location: textValue(vevent.location),
      startTime: vevent.start.toISOString(),
      endTime: vevent.end.toISOString(),
      allDay: vevent.datetype === 'date',
    });
  }

  return events;
}

async function upsertEvent(db: PostgresClient, ownerUserId: string, source: IcsSource, event: ParsedIcsEvent): Promise<void> {
  await db.withUserScope(ownerUserId, (session) =>
    session.query(
      `insert into calendar_events (user_id, source, external_id, title, description, location, start_time, end_time, all_day)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (source, external_id) do update set
         title = excluded.title,
         description = excluded.description,
         location = excluded.location,
         start_time = excluded.start_time,
         end_time = excluded.end_time,
         all_day = excluded.all_day,
         updated_at = now()`,
      [ownerUserId, source, event.externalId, event.title, event.description, event.location, event.startTime, event.endTime, event.allDay],
    ),
  );
}

export async function syncFeedOnce(db: PostgresClient, ownerUserId: string, feed: IcsFeedConfig, shouldMask: boolean): Promise<void> {
  const response = await fetchWithRetry(feed.url, {});
  if (!response.ok) {
    throw new Error(`fetching ${feed.source} ICS feed failed: ${response.status} ${response.statusText}`);
  }
  const icsText = await response.text();

  // The window the feed is authoritative over, and the marker that tells the prune which rows this
  // pass wrote. Postgres's clock, not Node's, so `updated_at < passStart` is a like-for-like
  // comparison against the updated_at the upsert's own now() stamps.
  const passStart = await readPassStart(db, ownerUserId);
  const { windowEnd } = resolvePruneBounds(passStart);

  const events = toParsedEvents(icsText, passStart, new Date(windowEnd));
  const toWrite = feed.source === 'outlook' ? events.map((e) => applyPrivacyMask(e, shouldMask)) : events;

  let failures = 0;
  for (const event of toWrite) {
    try {
      await upsertEvent(db, ownerUserId, feed.source, event);
    } catch (err) {
      failures += 1;
      log.error(`failed to upsert ${feed.source} calendar event ${event.externalId} (skipped, will retry next poll)`, err);
    }
  }

  const pruned = await pruneStaleEvents(db, ownerUserId, feed, passStart, toWrite.length > 0 && failures === 0);

  log.info(`synced ${toWrite.length} event(s) from ${feed.source} calendar feed${pruned > 0 ? `, pruned ${pruned} no longer in it` : ''}`);
}

// Postgres's own clock, read in the same scoped shape every other statement here uses.
async function readPassStart(db: PostgresClient, ownerUserId: string): Promise<Date> {
  const rows = await db.withUserScope(ownerUserId, (session) => session.query<{ now: string }>('select now() as now'));
  return new Date(rows[0].now);
}

// The span the prune may touch, derived from the pass marker: [passStart, pass + 90 days), tested
// against the row's own end. Exported so verification asserts the guard arithmetic itself rather
// than inferring it from a fake delete. See the header for why each edge is where it is.
export function resolvePruneBounds(passStart: Date): { notBefore: string; windowEnd: string } {
  return {
    notBefore: passStart.toISOString(),
    windowEnd: new Date(passStart.getTime() + EXPANSION_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString(),
  };
}

// Deletes rows this pass did not write — see the header for why each guard exists. Returns how
// many were removed, for the caller's log line.
async function pruneStaleEvents(
  db: PostgresClient,
  ownerUserId: string,
  feed: IcsFeedConfig,
  passStart: Date,
  safeToPrune: boolean,
): Promise<number> {
  if (!safeToPrune) return 0;

  const { notBefore, windowEnd } = resolvePruneBounds(passStart);

  // `end_time >= notBefore` is the exact mirror of the parse-time skip: toParsedEvents writes a
  // row only when it has not already ended, so anything with end_time before the pass is genuinely
  // still in the feed and merely out of scope — not dropped. History stays put.
  const rows = await db.withUserScope(ownerUserId, (session) =>
    session.query<{ external_id: string }>(
      `delete from calendar_events
       where user_id = $1
         and source = $2
         and updated_at < $3
         and end_time >= $3
         and start_time < $4
       returning external_id`,
      [ownerUserId, feed.source, notBefore, windowEnd],
    ),
  );

  return rows.length;
}

export async function syncAllFeedsOnce(db: PostgresClient, config: IcsSyncConfig): Promise<void> {
  for (const feed of config.feeds) {
    try {
      await syncFeedOnce(db, config.ownerUserId, feed, config.maskWorkCalendar);
    } catch (err) {
      log.error(`${feed.source} calendar sync failed (will retry next interval)`, err);
    }
  }
}

export type IcsSyncConfigResolver = () => Promise<IcsSyncConfig | undefined>;

export function startIcsSyncLoop(
  db: PostgresClient,
  resolveConfig: IcsSyncConfigResolver,
  intervalMs: number,
): NodeJS.Timeout {
  const tick = async (): Promise<void> => {
    // Undefined means "nothing configured right now" — a normal state, not an error. The loop stays
    // alive so a Settings save later starts syncing without the package being reloaded.
    const config = await resolveConfig();
    if (!config) return;
    await syncAllFeedsOnce(db, config);
  };

  tick().catch((err) => log.error('initial calendar sync failed', err));
  const timer = setInterval(() => {
    tick().catch((err) => log.error('calendar sync poll failed', err));
  }, intervalMs);
  timer.unref();
  return timer;
}
