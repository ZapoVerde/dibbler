/**
 * @file orchestrator/src/util/cronSchedule.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — five-field cron parsing and "next occurrence" arithmetic
 * @description
 * `scheduled_jobs` could only express "once" and "daily at HH:MM" until deployments asked for a
 * weekly review or an every-six-hours sweep. Rather than adding a `weekly` kind and then a
 * `monthly` kind and then a `every-n-minutes` kind, this is the single vocabulary that covers all
 * of them: a standard five-field cron expression (`minute hour day-of-month month day-of-week`,
 * no seconds field, no `@daily` macros) plus a separate "interval" kind for a fixed cadence, which
 * cron cannot express cleanly.
 *
 * Deliberately hand-written rather than a dependency: the grammar is small and closed, and a
 * scheduler whose failure mode is "silently never fires" deserves code this project can read
 * (docs/conventions.md on the 300-line budget and one-role-per-file). The one behaviour worth
 * being pedantic about is DST, and that comes from `zonedTime.ts`, not from the parser.
 *
 * **Matching semantics match Vixie cron.** If both day-of-month and day-of-week are restricted, a
 * day matches when *either* does; when only one is restricted, only that one decides. Getting this
 * backwards is the classic cron bug, so it is stated here and covered by the verify script.
 *
 * **DST.** The scan walks calendar days in the target zone and asks `zonedTimeToUtc` for each
 * candidate wall clock.
 *  - A wall clock the zone skips (spring forward) does not round-trip, so that day's occurrence is
 *    skipped rather than invented at a time no clock ever read.
 *  - A wall clock the zone repeats (fall back) resolves to one instant; because the search starts
 *    strictly after the previous fire, the repeated hour fires once, not twice. A household alarm
 *    going off twice at 01:30 is a bug, not a feature.
 *
 * @api-declaration
 * parseCron(expression) — CronSchedule; throws a message naming the offending field
 * cronMatchesDay(schedule, year, month, day) — whether the day-of-month/month/day-of-week fields match
 * nextCronOccurrence(expressionOrSchedule, timeZone, after, maxDays?) — the next instant strictly
 *   after `after`, or a thrown Error when nothing matches within `maxDays`
 * nextIntervalOccurrence(previousScheduledAt, intervalSeconds, now) — the next instant on the
 *   interval's phase, skipping every missed slot instead of bursting them
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { calendarPartsInZone, localWallClock, zonedTimeToUtc } from './zonedTime.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Four years covers a Feb-29-only expression plus a leap-year boundary. */
const DEFAULT_MAX_DAYS = 366 * 4;

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface CronSchedule {
  minutes: number[];
  hours: number[];
  /** null means the field was `*` — "no restriction", which the dom/dow matching rule needs to
   *  distinguish from "every value listed explicitly". */
  daysOfMonth: number[] | null;
  months: number[] | null;
  daysOfWeek: number[] | null;
}

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  names?: readonly string[];
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES },
  { name: 'day-of-week', min: 0, max: 6, names: DAY_NAMES },
];

function valueFor(token: string, spec: FieldSpec, expression: string): number {
  const lower = token.toLowerCase();
  if (spec.names) {
    const index = spec.names.indexOf(lower);
    if (index >= 0) return spec.names === MONTH_NAMES ? index + 1 : index;
  }
  if (!/^\d+$/.test(lower)) {
    throw new Error(
      `cron expression "${expression}": "${token}" is not a valid ${spec.name} (expected ${spec.min}-${spec.max}${spec.names ? ` or a three-letter name` : ''})`,
    );
  }
  const value = Number(lower);
  if (value < spec.min || value > spec.max) {
    throw new Error(`cron expression "${expression}": ${spec.name} ${value} is outside ${spec.min}-${spec.max}`);
  }
  return value;
}

function expandField(raw: string, spec: FieldSpec, expression: string): number[] | null {
  if (raw === '*') return null;
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    if (part === '') throw new Error(`cron expression "${expression}": empty list entry in ${spec.name} field`);
    const [rangePart, stepPart] = part.split('/');
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) {
        throw new Error(`cron expression "${expression}": step "${stepPart}" in ${spec.name} must be a positive integer`);
      }
      step = Number(stepPart);
    }
    if (rangePart === '*') {
      for (let v = spec.min; v <= spec.max; v += step) values.add(v);
      continue;
    }
    const bounds = rangePart.split('-');
    if (bounds.length > 2) throw new Error(`cron expression "${expression}": malformed range "${rangePart}" in ${spec.name}`);
    const start = valueFor(bounds[0]!, spec, expression);
    const end = bounds.length === 2 ? valueFor(bounds[1]!, spec, expression) : start;
    if (end < start) throw new Error(`cron expression "${expression}": range "${rangePart}" in ${spec.name} runs backwards`);
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return [...values].sort((a, b) => a - b);
}

export function parseCron(expression: string): CronSchedule {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `cron expression "${expression}" has ${fields.length} fields; five are required: "minute hour day-of-month month day-of-week"`,
    );
  }
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  return {
    minutes: expandField(minute, FIELDS[0]!, expression) ?? range(0, 59),
    hours: expandField(hour, FIELDS[1]!, expression) ?? range(0, 23),
    daysOfMonth: expandField(dom, FIELDS[2]!, expression),
    months: expandField(month, FIELDS[3]!, expression),
    daysOfWeek: expandField(dow, FIELDS[4]!, expression),
  };
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let v = from; v <= to; v++) out.push(v);
  return out;
}

/** Day-of-week for a calendar date, independent of any time zone (the caller supplies the date the
 *  wall clock in the target zone shows, so this is the weekday a person would name). */
function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function cronMatchesDay(schedule: CronSchedule, year: number, month: number, day: number): boolean {
  if (schedule.months && !schedule.months.includes(month)) return false;
  const domOk = schedule.daysOfMonth === null || schedule.daysOfMonth.includes(day);
  const dowOk = schedule.daysOfWeek === null || schedule.daysOfWeek.includes(weekdayOf(year, month, day));
  // Vixie cron: two unrestricted fields mean "every day"; two restricted fields mean "either".
  if (schedule.daysOfMonth === null && schedule.daysOfWeek === null) return true;
  if (schedule.daysOfMonth === null) return dowOk;
  if (schedule.daysOfWeek === null) return domOk;
  return domOk || dowOk;
}

export function nextCronOccurrence(
  expressionOrSchedule: string | CronSchedule,
  timeZone: string,
  after: Date,
  maxDays = DEFAULT_MAX_DAYS,
): Date {
  const schedule = typeof expressionOrSchedule === 'string' ? parseCron(expressionOrSchedule) : expressionOrSchedule;
  const start = new Date(Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS);

  const first = calendarPartsInZone(start, timeZone);
  for (let dayOffset = 0; dayOffset <= maxDays; dayOffset++) {
    const dayDate = new Date(Date.UTC(first.year, first.month - 1, first.day) + dayOffset * DAY_MS);
    const year = dayDate.getUTCFullYear();
    const month = dayDate.getUTCMonth() + 1;
    const day = dayDate.getUTCDate();
    if (!cronMatchesDay(schedule, year, month, day)) continue;

    for (const hour of schedule.hours) {
      for (const minute of schedule.minutes) {
        const candidate = zonedTimeToUtc(year, month, day, hour, minute, timeZone);
        // A skipped wall clock (spring forward) does not round-trip: skip it rather than firing at
        // a time that never existed on a clock in that zone.
        const shown = localWallClock(candidate, timeZone);
        if (shown.year !== year || shown.month !== month || shown.day !== day || shown.hour !== hour || shown.minute !== minute) {
          continue;
        }
        if (candidate.getTime() < start.getTime()) continue;
        return candidate;
      }
    }
  }
  throw new Error(`cron expression "${typeof expressionOrSchedule === 'string' ? expressionOrSchedule : '(schedule)'}" never matches within ${maxDays} days`);
}

/** Phase-preserving interval arithmetic, the same rule OpenCode's automations use: advance from the
 *  *scheduled* instant, not from now, and jump over every missed slot. A three-hour outage on an
 *  hourly job produces one catch-up run, not three back-to-back ones. */
export function nextIntervalOccurrence(previousScheduledAt: Date, intervalSeconds: number, now: Date): Date {
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 1) {
    throw new Error(`intervalSeconds must be a positive number, got ${intervalSeconds}`);
  }
  const step = intervalSeconds * 1000;
  const anchor = previousScheduledAt.getTime();
  const elapsed = Math.max(0, now.getTime() - anchor);
  const periods = Math.floor(elapsed / step) + 1;
  return new Date(anchor + periods * step);
}
