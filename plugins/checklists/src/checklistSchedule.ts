/**
 * @file plugins/checklists/src/checklistSchedule.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — local-time evaluation for checklist schedules
 * @description
 * The whole "does this deploy today?" question is answered here, in the checklist's own IANA zone,
 * not the process's clock and not UTC. A checklist is active when its local weekday matches its
 * days_of_week (an empty list matches every day) and its local minute-of-day is inside
 * [startMinute, endMinute). The end is exclusive, so a morning window disappears at exactly noon.
 *
 * @api-declaration
 * localParts(now, timezone) — local date, weekday index, and minute-of-day
 * isActiveNow(daysOfWeek, startMinute, endMinute, now, timezone) — the schedule predicate
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface LocalParts {
  /** YYYY-MM-DD in the checklist's zone. */
  date: string;
  /** 0=Sunday .. 6=Saturday. */
  day: number;
  /** Minutes after local midnight. */
  minute: number;
}

export function localParts(now: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = get('weekday');
  const day = WEEKDAY_INDEX[weekday];
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  if (day === undefined || Number.isNaN(hour) || Number.isNaN(minute)) {
    throw new Error(`could not resolve local time for timezone "${timezone}"`);
  }
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    day,
    minute: hour * 60 + minute,
  };
}

export function isActiveNow(
  daysOfWeek: number[],
  startMinute: number,
  endMinute: number,
  now: Date,
  timezone: string,
): boolean {
  const local = localParts(now, timezone);
  const dayMatches = daysOfWeek.length === 0 || daysOfWeek.includes(local.day);
  return dayMatches && local.minute >= startMinute && local.minute < endMinute;
}
