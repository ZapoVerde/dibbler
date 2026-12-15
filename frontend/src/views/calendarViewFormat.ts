/**
 * @file frontend/src/views/calendarViewFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — household-calendar date arithmetic and day grouping for CalendarView
 * @description
 * The calendar-day helpers CalendarView's render tree needs, lifted out of the view so the
 * timezone-sensitive arithmetic is testable without React: converting an instant to a day string in
 * the deployment zone, adding days to a Y-M-D string, formatting a day heading, computing which days
 * a multi-day all-day event spans, bucketing events into a seeded range of days, and formatting an
 * event's time. Every function is deterministic input-in/value-out with no state, fetching, or
 * mutation.
 *
 * Two non-obvious rules are encoded here. Day strings are anchored to UTC midnight internally so
 * the workspace's real zone and DST never shift a date to a neighbour. All-day event ends follow
 * the ICS DTEND convention (exclusive), so a multi-day event appears on each day from start through
 * the day before its end — matching Cozi's repeating banner.
 *
 * @api-declaration
 * isoDateInZone(date, timeZone) — the Y-M-D day of an instant in the deployment zone.
 * zonedDateTimeToInstant(date, time, timeZone) — an ISO instant for an install-zone wall clock.
 * addDays(isoDay, days) — calendar-day arithmetic on a Y-M-D string, DST-safe.
 * formatDayHeading(isoDay) — the weekday/year/month/day heading for an already-correct day string.
 * buildDayGroups(events, timezone, rangeStart, rangeEnd) — Map of every day in the inclusive range
 * (always seeded, even when empty) to the events appearing that day.
 * formatTime(event) — "All day" or a localized start–end time range.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { CalendarEvent } from '../api/types';

// Household-local calendar day, not the browser's own — same reasoning as
// components/TodayAgenda.tsx and getCalendarScheduleTool.ts's own default range.
export function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// The offset, in minutes, that `timeZone` is ahead of UTC at the given instant. Taken from
// Intl's own wall-clock rendering of that instant rather than a hard-coded table, so a zone's
// real DST rules are used. `hourCycle: 'h23'` keeps midnight at 00 rather than "24", which would
// throw the arithmetic off by a whole day for zones whose offset makes the local time cross it.
function offsetMinutes(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instantMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - instantMs) / 60_000);
}

// A household-zone wall clock ("2026-07-15" + "09:00") to an ISO instant. The browser's own zone
// is never consulted: `new Date(\`${date}T${time}\`)` would read those digits as local time here,
// which is exactly the bug this replaces once the deployment zone differs from the browser's.
//
// The offset depends on the instant being computed, so the conversion is iterated once: guess the
// offset at the naive UTC reading, apply it, then read the offset at that candidate instant and
// apply it again. One extra pass is enough for every real zone transition; the second reading
// settles the answer for a time that falls inside a DST gap or immediately after a shift.
export function zonedDateTimeToInstant(date: string, time: string, timeZone: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const naiveMs = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  const firstOffset = offsetMinutes(naiveMs, timeZone);
  const candidateMs = naiveMs - firstOffset * 60_000;
  const settledOffset = offsetMinutes(candidateMs, timeZone);
  const settledMs = naiveMs - settledOffset * 60_000;
  return new Date(settledMs).toISOString();
}

// Pure calendar-day arithmetic on a Y-M-D string, same as getCalendarScheduleTool.ts's addDays —
// anchored to UTC internally so it's unaffected by the workspace's actual zone or DST.
export function addDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// isoDay is already the correct calendar day (from isoDateInZone above) — format it as a fixed
// UTC midnight instant so no further timezone conversion can shift it to a neighboring day.
export function formatDayHeading(isoDay: string): string {
  return new Date(`${isoDay}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

// Every calendar day an event should appear under. A plain (non-all-day) event lives on the single
// day it starts. A multi-day all-day event (icsSync.ts stores start/end per the ICS DTEND
// convention — end is exclusive) belongs on every day from its start through the day before its
// end, matching Cozi's own app, which repeats a multi-day banner event on each day it spans rather
// than showing it once under its first day.
function daysSpanned(event: CalendarEvent, timezone: string): string[] {
  const startDay = isoDateInZone(new Date(event.startTime), timezone);
  if (!event.allDay) return [startDay];
  const endDayExclusive = isoDateInZone(new Date(event.endTime), timezone);
  const days: string[] = [];
  for (let day = startDay; day < endDayExclusive; day = addDays(day, 1)) days.push(day);
  return days.length > 0 ? days : [startDay];
}

// One entry per calendar day in [rangeStart, rangeEnd] inclusive, always present even with nothing
// scheduled, so the agenda reads as a continuous week rather than only the days that happen to have
// events. Multi-day events are repeated into every day they touch within that window (daysSpanned
// above); a span is clamped to the window simply by only ever writing into days already seeded here.
export function buildDayGroups(events: CalendarEvent[], timezone: string, rangeStart: string, rangeEnd: string): Map<string, CalendarEvent[]> {
  const days = new Map<string, CalendarEvent[]>();
  for (let day = rangeStart; day <= rangeEnd; day = addDays(day, 1)) days.set(day, []);
  for (const event of events) {
    for (const day of daysSpanned(event, timezone)) {
      days.get(day)?.push(event);
    }
  }
  return days;
}

export function formatTime(event: CalendarEvent): string {
  if (event.allDay) return 'All day';
  const start = new Date(event.startTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const end = new Date(event.endTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${start} – ${end}`;
}
