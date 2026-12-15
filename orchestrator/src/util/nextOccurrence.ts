/**
 * @file orchestrator/src/util/nextOccurrence.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — IANA-timezone-aware "next daily occurrence" arithmetic
 * @description
 * Moved here from plugins/temporal (its original home) once orchestrator/src/orchestrator/
 * agentRoutineDispatch.ts needed the exact same "daily" next_run_at arithmetic scheduled_jobs'
 * alarm dispatch (plugins/temporal/src/jobPoll.ts) already relied on — a plugin can depend on
 * @dibbler/orchestrator but never the reverse (orchestrator/pluginLoader.ts's own doc), so core
 * code needing this couldn't import it from the plugin. Rather than fork the DST-aware math into
 * two copies that could silently drift, this is now the one copy; plugins/temporal imports it
 * back via @dibbler/orchestrator/next-occurrence like any other cross-package dependency here.
 *
 * The conversion itself now lives in `zonedTime.ts`, because cron support needed the same
 * guess-and-correct loop and a second copy would be exactly the drift this move prevented. This
 * module stays as the "daily" vocabulary a caller already imports; the general scheduling
 * arithmetic is `scheduleNext.ts`.
 *
 * Unlike plugins/math-utils' date_math (deliberately abstract calendar-day arithmetic with no
 * real timezone conversion involved), a recurring "8:30 AM in America/New_York" genuinely needs
 * to know that zone's UTC offset on a given date, including across a DST transition — that's a
 * real timezone-database lookup, not just day counting.
 *
 * @api-declaration
 * nextDailyOccurrence(timeOfDay, timeZone, after) — the next UTC instant, strictly after `after`,
 *   at which the wall clock in timeZone reads timeOfDay ('HH:MM')
 *
 * @contract
 *   assertions:
 *     purity:          pure (Intl.DateTimeFormat only; no external IO)
 *     state_ownership: []
 *     external_io:     []
 */

import { calendarPartsInZone, zonedTimeToUtc } from './zonedTime.js';

const DAY_MS = 86_400_000;

export function nextDailyOccurrence(timeOfDay: string, timeZone: string, after: Date): Date {
  const match = /^(\d{2}):(\d{2})$/.exec(timeOfDay);
  if (!match) throw new Error(`time_of_day must be HH:MM, got "${timeOfDay}"`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error(`time_of_day must be a valid 24h HH:MM, got "${timeOfDay}"`);

  let { year, month, day } = calendarPartsInZone(after, timeZone);
  let candidate = zonedTimeToUtc(year, month, day, hour, minute, timeZone);
  while (candidate.getTime() <= after.getTime()) {
    const nextDay = new Date(Date.UTC(year, month - 1, day) + DAY_MS);
    year = nextDay.getUTCFullYear();
    month = nextDay.getUTCMonth() + 1;
    day = nextDay.getUTCDate();
    candidate = zonedTimeToUtc(year, month, day, hour, minute, timeZone);
  }
  return candidate;
}
