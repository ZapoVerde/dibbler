/**
 * @file plugins/recipes/ui/mealPlanViewFormat.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — week arithmetic and grouping for MealPlanView
 * @description
 * The meal plan is read a week at a time, and the workspace's week starts on Sunday. That makes the
 * view's spine a date: which Sunday the slider is on, which seven days that covers, and how each
 * one is labelled. All of it is derived here so it can be tested without React, and so the view
 * contains no calendar arithmetic of its own.
 *
 * Day strings are Y-M-D and every operation is anchored to UTC internally, the same rule
 * calendarViewFormat.ts follows: by the time a Y-M-D string exists the zone conversion has already
 * happened (the view resolves "today" in workspace_timezone before calling anything here), and using
 * a local Date would reintroduce the offset this module exists to keep out.
 *
 * `buildWeekDays` always returns seven days, including empty ones. A meal plan with nothing on
 * Tuesday should still show Tuesday — "nothing planned" is information, and a list that collapses
 * empty days cannot be read as a week.
 *
 * @api-declaration
 * isoDateInZone(date, timeZone) — the Y-M-D day of an instant in the deployment zone
 * addDays(isoDate, days) — calendar-day arithmetic on a Y-M-D string
 * weekStart(isoDate) — the Sunday on or before that date
 * shiftWeek(isoDate, weeks) — that date's week start, moved whole weeks (negative goes back)
 * buildWeekDays(weekStartDate) — the seven Y-M-D days of that week, Sunday first
 * formatDateRange(from, to) — "15 – 21 Nov 2026"; a local copy of core's lib/dateRange (see its
 *   own comment for why), guarded against drift by verify-meal-plan-week.mjs
 * formatWeekLabel(weekStartDate) — that week's own range, Sun–Sat
 * formatDayHeading(isoDate) — "Mon 16 Nov" for a day row
 * formatDayShort(isoDate) — "Mon" for a column heading
 * groupByDate(entries) — Map of planned date to its entries, dates sorted ascending
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { MealPlanEntry } from './api-types';

const WEEK_DAYS = 7;
/** Sunday. JS getUTCDay() is 0 for Sunday, which is why this is a number rather than a name. */
export const WEEK_START_DAY = 0;

/** Household-local calendar day, not the browser's own — the slider's "this week" must be the same
 *  seven days the server resolves for its own defaults. */
export function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekStart(isoDate: string): string {
  const dayOfWeek = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  const back = (dayOfWeek - WEEK_START_DAY + WEEK_DAYS) % WEEK_DAYS;
  return addDays(isoDate, -back);
}

export function shiftWeek(isoDate: string, weeks: number): string {
  return addDays(weekStart(isoDate), weeks * WEEK_DAYS);
}

export function buildWeekDays(weekStartDate: string): string[] {
  return Array.from({ length: WEEK_DAYS }, (_, index) => addDays(weekStartDate, index));
}

/** A Y-M-D string formatted as a fixed UTC instant, so no further zone conversion can shift it to a
 *  neighbouring day. The range is spelled out because seven days can straddle two months or years.
 *
 *  Deliberately a local copy rather than an import from core's `lib/dateRange.ts`, which holds the
 *  same formatting for the Shopping view. A package's UI may import core's `lib/`, but this module is
 *  loaded directly by a Node verify script, which cannot resolve the `@dibbler/frontend/*` alias;
 *  and the sibling-package convention in this repo is to duplicate a small pure function rather than
 *  introduce a cross-boundary dependency for it. `verify-date-range.mjs` asserts the two agree, which
 *  is what stops a copy from drifting into "29 Nov – 5 Dec" on one tab and something else on another. */
export function formatDateRange(fromDate: string, toDate: string): string {
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  const day = (date: Date) => date.toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric' });
  const month = (date: Date) => date.toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short' });
  const year = (date: Date) => date.toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric' });
  if (fromDate === toDate) return `${day(start)} ${month(start)} ${year(start)}`;
  if (month(start) === month(end) && year(start) === year(end)) {
    return `${day(start)} – ${day(end)} ${month(end)} ${year(end)}`;
  }
  if (year(start) === year(end)) {
    return `${day(start)} ${month(start)} – ${day(end)} ${month(end)} ${year(end)}`;
  }
  return `${day(start)} ${month(start)} ${year(start)} – ${day(end)} ${month(end)} ${year(end)}`;
}

/** The week label for the slider: its Sunday through the following Saturday. */
export function formatWeekLabel(weekStartDate: string): string {
  return formatDateRange(weekStartDate, addDays(weekStartDate, WEEK_DAYS - 1));
}

export function formatDayHeading(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function formatDayShort(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short' });
}

export function groupByDate(entries: MealPlanEntry[]): Map<string, MealPlanEntry[]> {
  const byDate = new Map<string, MealPlanEntry[]>();
  for (const entry of entries) {
    // Key by the calendar day, not by the whole value the caller sent. The tool asks Postgres for
    // text now, but a timestamp-shaped value ("2026-11-19T00:00:00.000Z") must still land on its
    // day — the week grid looks days up by their plain Y-M-D headings, so anything longer silently
    // produced seven empty days rather than an error.
    const day = entry.plannedDate.slice(0, 10);
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day)!.push(entry);
  }
  return new Map([...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)));
}
