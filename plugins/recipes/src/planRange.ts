/**
 * @file plugins/recipes/src/planRange.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — the date window a meal plan read or shopping run covers
 * @description
 * A household plans in weeks, and its week starts on Sunday: the meal-plan view is a week-by-week
 * slider showing last week, this week and next week, and the tools default to the same window so
 * "what's the plan this week" and the visible tab mean the same seven days.
 *
 * Resolving "this week" needs the workspace's zone, not the server's. These tools used
 * `new Date().toISOString().slice(0, 10)`, so a server on UTC flipped to tomorrow at a datacenter's
 * midnight; plugins/calendar's get_calendar_schedule had the same bug and fixed it the same way.
 * This module is that fix, shared by both recipes tools so they cannot drift.
 *
 * Two defaults are deliberately different, and the second one is the one an install actually
 * described. `resolvePlanRange` (a read) answers for the whole Sun–Sat week, including days already
 * past — that is what "this week" means, and last week's meals are still last week's.
 *
 * `resolveGenerationRange` (a shopping run) is a rolling seven days starting today, not a calendar
 * week. The case it exists for: shopping on Saturday for Sunday-to-Wednesday. A week-aligned window
 * answered Saturday with "Saturday", so the shop for the coming week found nothing; a rolling window
 * answers it with Saturday-to-Friday, which covers the meals being bought for. It also means the
 * window never changes shape depending on which weekday someone happens to shop on. Widen it with an
 * explicit start_date/end_date when a planned week needs shopping early; those are honoured as given,
 * including a past week, because re-shopping a past week is a real thing to want.
 *
 * @api-declaration
 * isoDateInZone(date, timeZone) — the Y-M-D day of an instant in an IANA zone
 * addDays(isoDate, days) — calendar-day arithmetic on a Y-M-D string, DST-safe
 * weekStart(isoDate) — the Sunday on or before that date
 * weekEnd(isoDate) — the Saturday of that date's week
 * shiftWeek(isoDate, weeks) — that date's week start, moved whole weeks (negative goes back)
 * resolvePlanRange(args, timeZone, now?) — the Sun–Sat week containing today, or an explicit range
 * resolveGenerationRange(args, timeZone, now?) — a rolling seven days from today, or an explicit range
 *
 * @contract
 *   assertions:
 *     purity:          pure (the clock is injectable via `now`, defaulted for real callers)
 *     state_ownership: []
 *     external_io:     []
 */

export interface PlanRangeArgs {
  start_date?: string;
  end_date?: string;
}

/** Days in a week, and the day it starts on: Sunday (JS getUTCDay() === 0). */
const DAYS_IN_WEEK = 7;
export const WEEK_START_DAY = 0;

export function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Anchored to UTC internally: once we hold a Y-M-D string the zone conversion has already happened,
// and a local Date here would reintroduce the offset this module exists to remove.
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The Sunday on or before `isoDate`. A date that is already a Sunday is its own week start. */
export function weekStart(isoDate: string): string {
  const dayOfWeek = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  const back = (dayOfWeek - WEEK_START_DAY + DAYS_IN_WEEK) % DAYS_IN_WEEK;
  return addDays(isoDate, -back);
}

/** The Saturday ending `isoDate`'s week. */
export function weekEnd(isoDate: string): string {
  return addDays(weekStart(isoDate), DAYS_IN_WEEK - 1);
}

/** That date's week start, moved whole weeks. Negative goes back, so the slider is one function. */
export function shiftWeek(isoDate: string, weeks: number): string {
  return addDays(weekStart(isoDate), weeks * DAYS_IN_WEEK);
}

export function resolvePlanRange(args: PlanRangeArgs, timeZone: string, now: Date = new Date()): {
  startDate: string;
  endDate: string;
} {
  if (args.start_date) {
    return { startDate: args.start_date, endDate: args.end_date ?? addDays(args.start_date, DAYS_IN_WEEK - 1) };
  }
  const today = isoDateInZone(now, timeZone);
  const startDate = weekStart(today);
  return { startDate, endDate: args.end_date ?? addDays(startDate, DAYS_IN_WEEK - 1) };
}

/**
 * The window a shopping run covers: seven days from today, not the calendar week.
 *
 * The case: shopping on a Saturday for Sunday-to-Wednesday. A week-aligned window would answer
 * Saturday with just Saturday, so the shop for the coming week would find nothing to buy; a rolling
 * week answers it with Saturday-to-Friday, which covers everything being cooked for. The window also
 * never changes shape by weekday, which is what makes the button's promise ("the next seven days")
 * true every day.
 *
 * An explicit start_date wins outright — a past week, a fortnight, a single date are all real
 * things to want — and then end_date behaves as it does for a read: six days after the start unless
 * given.
 */
export function resolveGenerationRange(args: PlanRangeArgs, timeZone: string, now: Date = new Date()): {
  startDate: string;
  endDate: string;
} {
  if (args.start_date) {
    return { startDate: args.start_date, endDate: args.end_date ?? addDays(args.start_date, DAYS_IN_WEEK - 1) };
  }
  const startDate = isoDateInZone(now, timeZone);
  return { startDate, endDate: args.end_date ?? addDays(startDate, DAYS_IN_WEEK - 1) };
}
