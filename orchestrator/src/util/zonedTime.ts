/**
 * @file orchestrator/src/util/zonedTime.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — IANA-zone wall-clock <-> UTC instant conversion
 * @description
 * The two primitives every schedule calculation needs, so there is one copy rather than one per
 * scheduling module. `nextOccurrence.ts` had these privately until cron support arrived: a cron
 * expression is a set of wall-clock (hour, minute) pairs in a named zone, so answering "when does
 * it next fire" needs the same conversion a daily job needed, plus the same idea of "which
 * calendar day is it there". Duplicating the guess-and-correct loop into a second module is the
 * exact drift this project lifts helpers to avoid (the `htmlToMarkdown.ts` precedent).
 *
 * `zonedTimeToUtc` uses the standard technique — guess UTC, see what wall clock that guess actually
 * shows in the target zone, correct by the difference — which converges in at most two iterations
 * because offsets only differ by whole minutes and only change at a DST boundary. No library
 * dependency: `Intl.DateTimeFormat` already carries the IANA database.
 *
 * A wall clock that does not exist (the hour a spring-forward skips) cannot be represented as an
 * instant. `zonedTimeToUtc` still returns a converged instant for it, but `localWallClock` is what
 * a caller uses to notice the round trip did not hold and skip that occurrence — the rule a cron
 * scheduler has to follow rather than inventing a time nobody's clock ever reads.
 *
 * @api-declaration
 * calendarPartsInZone(date, timeZone) — the {year, month, day} the wall clock shows there
 * zonedTimeToUtc(year, month, day, hour, minute, timeZone) — the best-fit UTC instant
 * localWallClock(date, timeZone) — {year, month, day, hour, minute} that zone shows, for a round-trip check
 *
 * @contract
 *   assertions:
 *     purity:          pure (Intl.DateTimeFormat only; no external IO)
 *     state_ownership: []
 *     external_io:     []
 */

const CALENDAR_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function partsInZone(date: Date, timeZone: string): WallClockParts {
  const parts = new Intl.DateTimeFormat('en-US', { ...CALENDAR_FORMAT_OPTIONS, timeZone }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

export function calendarPartsInZone(date: Date, timeZone: string): { year: number; month: number; day: number } {
  const { year, month, day } = partsInZone(date, timeZone);
  return { year, month, day };
}

export function localWallClock(date: Date, timeZone: string): WallClockParts {
  return partsInZone(date, timeZone);
}

export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetMs = Date.UTC(year, month - 1, day, hour, minute);
  let guessMs = targetMs;
  for (let i = 0; i < 3; i++) {
    const shown = partsInZone(new Date(guessMs), timeZone);
    const shownMs = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute);
    const diff = targetMs - shownMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}
