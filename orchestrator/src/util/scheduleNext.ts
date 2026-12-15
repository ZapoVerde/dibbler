/**
 * @file orchestrator/src/util/scheduleNext.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — "when does this scheduled job fire next", for every kind
 * @description
 * Four schedule kinds now exist on `scheduled_jobs` (db/migrations/0152): once, daily, cron and
 * interval. Both dispatchers — plugins/temporal/src/jobPoll.ts for alarms and orchestrator/
 * orchestrator/agentRoutineDispatch.ts for agent routines — need the identical answer, and they
 * need it in the identical way, or an alarm and a routine created with the same expression would
 * fire at different times. This module is that one answer.
 *
 * It is deliberately a description of the *row*, not a query: a caller passes the fields it already
 * read. That keeps the arithmetic testable without a database and stops the two dispatchers from
 * each growing a branch of their own (the drift `nextOccurrence.ts`'s preamble already worried
 * about).
 *
 * Three cases are worth naming because they are where a scheduler usually goes wrong:
 *
 *  - **Once.** No schedule at all: the stored `next_run_at` IS the answer, and a fired 'once' job
 *    completes instead of recomputing. Callers check the kind before asking.
 *  - **Interval.** Phase-preserving, from the *scheduled* instant rather than from now, so an
 *    outage produces one catch-up firing rather than a burst (cronSchedule.ts's
 *    nextIntervalOccurrence).
 *  - **Cron.** Evaluated in the row's own zone, DST handled by skipping a wall clock the zone does
 *    not have (cronSchedule.ts).
 *
 * @api-declaration
 * ScheduledJobSchedule — the schedule fields a row carries, as a discriminated union by kind
 * nextScheduledRun(schedule, from) — the next instant strictly after `from`, or undefined for 'once'
 * describeSchedule(schedule) — a short human sentence for a tool result or a log line
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { nextCronOccurrence } from './cronSchedule.js';
import { nextDailyOccurrence } from './nextOccurrence.js';

export type ScheduledJobSchedule =
  | { kind: 'once'; nextRunAt: Date }
  | { kind: 'daily'; timeOfDay: string; timezone: string }
  | { kind: 'cron'; cronExpression: string; timezone: string }
  | { kind: 'interval'; intervalSeconds: number; anchorAt: Date; timezone: string };

/** The next instant this schedule is due, strictly after `from`. Undefined means "this job never
 *  recurs" — a 'once' job, whose next_run_at the caller already read. */
export function nextScheduledRun(schedule: ScheduledJobSchedule, from: Date): Date | undefined {
  switch (schedule.kind) {
    case 'once':
      return undefined;
    case 'daily':
      return nextDailyOccurrence(schedule.timeOfDay, schedule.timezone, from);
    case 'cron':
      return nextCronOccurrence(schedule.cronExpression, schedule.timezone, from);
    case 'interval':
      // Phase is anchored on the instant the job last was due, not on `from`. A job whose anchor is
      // in the future (created ahead of time) simply fires then.
      return nextIntervalAnchor(schedule.anchorAt, schedule.intervalSeconds, from);
  }
}

/** `nextIntervalOccurrence`, but tolerant of an anchor that has not arrived yet: the first fire is
 *  the anchor itself, and the phase is measured from there. */
function nextIntervalAnchor(anchorAt: Date, intervalSeconds: number, from: Date): Date {
  if (anchorAt.getTime() > from.getTime()) return anchorAt;
  const step = intervalSeconds * 1000;
  const periods = Math.floor((from.getTime() - anchorAt.getTime()) / step) + 1;
  return new Date(anchorAt.getTime() + periods * step);
}

/** One short sentence, for a tool result and for a log line. Deliberately not a natural-language
 *  re-rendering of the cron even when the model wrote it: repeating the expression is honest,
 *  paraphrasing it could disagree with what actually fires. */
export function describeSchedule(schedule: ScheduledJobSchedule): string {
  switch (schedule.kind) {
    case 'once':
      return `once at ${schedule.nextRunAt.toISOString()}`;
    case 'daily':
      return `daily at ${schedule.timeOfDay} ${schedule.timezone}`;
    case 'cron':
      return `cron "${schedule.cronExpression}" ${schedule.timezone}`;
    case 'interval':
      return `every ${formatInterval(schedule.intervalSeconds)}`;
  }
}

function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `${seconds} seconds`;
}
