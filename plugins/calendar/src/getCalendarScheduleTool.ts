/**
 * @file plugins/calendar/src/getCalendarScheduleTool.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — reads calendar events within a date range
 * @description
 * start_date/end_date default to today through six days out when omitted, same convention as
 * plugins/recipes' get_meal_plan — the common "what's on this week" ask shouldn't require the
 * model to compute a range itself. Filters by overlap (an event overlaps the range if it starts
 * before the range ends and ends after the range starts), not by start_time alone, so a
 * multi-day event that started before the window still shows up.
 *
 * "Today" is computed in the workspace_timezone setting (orchestratorSettings.ts, same live-read-
 * per-request value util/dateContext.ts uses for the LLM's own sense of "today"), not the
 * server's own clock — a server running in UTC would otherwise flip to the next day up to many
 * hours before deployments west of it actually see midnight, silently filtering out events that
 * are plainly "today" locally.
 *
 * The range bounds are resolved to absolute instants in that same zone
 * (resolveScheduleRangeBounds below), never left as bare `$n::date` casts. A `::date` cast resolves
 * against the *session's* TimeZone, which for this pool is UTC — so
 * `start_date = end_date = '2026-11-04'` used to mean 08:00 Nov 4 → 08:00 Nov 5 for a Singapore
 * household: tomorrow morning's events leaked into today, and today's pre-8am events vanished
 * (they sit before the window start). Two days of the week view were smeared by the workspace's
 * UTC offset in both directions.
 *
 * All-day rows are bounded against UTC dates instead of household-local ones. They are stored as
 * UTC-midnight instants representing a date (icsSync.ts's `vevent.start` for a VALUE=DATE entry,
 * googleSync.ts's `${value.date}T00:00:00.000Z`) — so their UTC date *is* the calendar date the
 * feed meant, and shifting them into household time would drag yesterday's banner into today.
 * `resolveScheduleRangeBounds` returns that second pair of bounds alongside the timed ones; the
 * SQL predicates only ever compare plain instants, so no `at time zone` cast sits in the query
 * where the session's TimeZone could change the answer.
 *
 * color_code/is_read_only are never stored (db/migrations/0013_calendar.sql) — sourceMeta.ts
 * derives them per row here, at read time, from source alone.
 *
 * visibility/linked_list_item_id/linked_note_id (db/migrations/0025_calendar_links_visibility.sql)
 * are passed straight through — visibility only ever gates the outbound Google push
 * (googleOutboundSync.ts, called from create/updateCalendarEventTool.ts), never what this read
 * returns, so a 'private' event is exactly as visible here as a 'shared' one.
 *
 * @api-declaration
 * createGetCalendarScheduleTool(settings) — returns the get_calendar_schedule RegisteredTool
 * resolveScheduleRangeBounds(startDate, endDate, timeZone) — the inclusive range of local calendar
 *   days resolved into the four absolute instants the query compares against (timed and all-day,
 *   each start/end); exported so verification asserts the boundary arithmetic directly
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session; reads workspace_timezone
 *                      live via settings on every call)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), orchestrator_settings (via settings)]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

type OrchestratorSettingsStore = PluginDeps['settings'];
import { sourceMeta, type CalendarSource } from './sourceMeta.js';

const VALID_SOURCES: CalendarSource[] = ['cozi', 'outlook', 'google', 'native'];
const DEFAULT_TIMEZONE = 'UTC'; // same safe default as adminServer.ts's getWorkspaceTimezone

interface GetCalendarScheduleArgs {
  start_date?: string;
  end_date?: string;
  sources?: CalendarSource[];
}

function isGetCalendarScheduleArgs(value: unknown): value is GetCalendarScheduleArgs {
  if (typeof value !== 'object' || value === null) return true;
  const v = value as Record<string, unknown>;
  if (v.start_date !== undefined && typeof v.start_date !== 'string') return false;
  if (v.end_date !== undefined && typeof v.end_date !== 'string') return false;
  if (v.sources !== undefined) {
    if (!Array.isArray(v.sources)) return false;
    if (!v.sources.every((s) => VALID_SOURCES.includes(s as CalendarSource))) return false;
  }
  return true;
}

function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Pure calendar-day arithmetic on a Y-M-D string, deliberately anchored to UTC internally so it's
// unaffected by the workspace's actual zone or DST — by the time we have startDate as a string,
// the zone conversion already happened once in isoDateInZone above.
function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The instant of local midnight for `isoDate` in `timeZone`. This is what Postgres's
// `($n::date)::timestamp at time zone $zone` resolves to, computed here instead so the day
// boundary is a plain, testable value rather than something only the database can evaluate.
// Two passes because the UTC offset at local midnight can differ from the offset at the same
// wall-clock reading taken in UTC, across a DST transition.
function zonedMidnightUtc(isoDate: string, timeZone: string): Date {
  const asUtc = new Date(`${isoDate}T00:00:00Z`);
  const offsetAt = (instant: Date): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(instant);
    const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)!.value);
    const wallClock = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    return wallClock - instant.getTime();
  };
  const firstGuess = new Date(asUtc.getTime() - offsetAt(asUtc));
  return new Date(asUtc.getTime() - offsetAt(firstGuess));
}

export interface ScheduleRangeBounds {
  /** First instant of the range, as a timed event should be tested against it. */
  timedStart: string;
  /** First instant past the range. */
  timedEnd: string;
  /** The same two bounds for all-day rows, which are UTC date markers — see the header. */
  allDayStart: string;
  allDayEnd: string;
}

/**
 * Resolves an inclusive [startDate, endDate] range of household-local calendar days into absolute
 * instants, twice: once in the deployment zone for timed rows, and once anchored to UTC for all-day
 * rows. Exported so the plugin's verification can assert the boundary arithmetic directly rather
 * than inferring it from a fake database.
 */
export function resolveScheduleRangeBounds(startDate: string, endDate: string, timeZone: string): ScheduleRangeBounds {
  const endExclusive = addDays(endDate, 1);
  return {
    timedStart: zonedMidnightUtc(startDate, timeZone).toISOString(),
    timedEnd: zonedMidnightUtc(endExclusive, timeZone).toISOString(),
    allDayStart: zonedMidnightUtc(startDate, 'UTC').toISOString(),
    allDayEnd: zonedMidnightUtc(endExclusive, 'UTC').toISOString(),
  };
}

// Overlap test over the bounds above. Both branches are plain instant comparisons so the predicate
// is identical whether Postgres or a fake evaluates it — the timezone reasoning lives entirely in
// resolveScheduleRangeBounds, which is a function, not a SQL fragment inside a `::date` cast.
const RANGE_PREDICATE = `and (
           (all_day and start_time < $5 and end_time > $6)
           or (not all_day and start_time < $3 and end_time > $4)
         )`;

export function createGetCalendarScheduleTool(settings: OrchestratorSettingsStore): RegisteredTool {
  return {
    definition: {
      name: 'get_calendar_schedule',
      description:
        'List calendar events overlapping a date range, across all sources (family, work, and Dibbler-native events) unless filtered. Defaults to today through the next 6 days if no dates are given.',
      parameters: {
        type: 'object',
        properties: {
          start_date: { type: 'string', description: 'Range start, as YYYY-MM-DD. Defaults to today.' },
          end_date: { type: 'string', description: 'Range end, as YYYY-MM-DD. Defaults to 6 days after start.' },
          sources: {
            type: 'array',
            items: { type: 'string', enum: VALID_SOURCES },
            description: 'Optional: restrict to these sources only. Defaults to all sources.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetCalendarScheduleArgs(args)) {
        throw new Error('get_calendar_schedule: start_date/end_date must be strings (YYYY-MM-DD), sources must be an array of valid source names');
      }
      const timezone = (await settings.get('workspace_timezone')) ?? DEFAULT_TIMEZONE;
      const startDate = args.start_date ?? isoDateInZone(new Date(), timezone);
      const endDate = args.end_date ?? addDays(startDate, 6);
      const sources = args.sources ?? VALID_SOURCES;
      const bounds = resolveScheduleRangeBounds(startDate, endDate, timezone);

      const rows = await ctx.db.query<{
        event_id: string;
        source: CalendarSource;
        title: string;
        description: string | null;
        location: string | null;
        start_time: string;
        end_time: string;
        all_day: boolean;
        assigned_members: string[];
        visibility: 'private' | 'shared';
        linked_list_item_id: string | null;
        linked_note_id: string | null;
      }>(
        `select event_id, source, title, description, location, start_time, end_time, all_day, assigned_members,
                visibility, linked_list_item_id, linked_note_id
         from calendar_events
         where user_id = $1
           and source = any($2)
           ${RANGE_PREDICATE}
         order by start_time`,
        [ctx.userId, sources, bounds.timedEnd, bounds.timedStart, bounds.allDayEnd, bounds.allDayStart],
      );

      return rows.map((r) => ({
        eventId: r.event_id,
        source: r.source,
        ...sourceMeta(r.source),
        title: r.title,
        description: r.description,
        location: r.location,
        startTime: r.start_time,
        endTime: r.end_time,
        allDay: r.all_day,
        assignedMembers: r.assigned_members,
        visibility: r.visibility,
        linkedListItemId: r.linked_list_item_id,
        linkedNoteId: r.linked_note_id,
      }));
    },
  };
}
