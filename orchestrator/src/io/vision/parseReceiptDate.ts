/**
 * @file orchestrator/src/io/vision/parseReceiptDate.ts
 * @stamp 2026-10-30
 * @architectural-role Pure Function — receipt date parsing
 * @description
 * Turns the wall-clock string a receipt prints into an absolute instant. Receipts print local time
 * with no offset, so UTC-only parsing silently shifts every row by the workspace's offset — a
 * Fremantle ticket reading "09:41 AM" stored as 09:41Z instead of 01:41Z, 8 hours wrong. The zone
 * therefore has to be supplied by the caller (orchestrator_settings.workspace_timezone), never
 * assumed.
 *
 * Supported shapes, all of which appear in the receipts on hand:
 *   28OCT26 13:53            ALDI-style compact month
 *   28/02/24 09:41 AM        City of Fremantle parking
 *   28/10/26                 date only, becomes local midnight
 *   2026-10-28T13:53:00Z     already absolute, parsed as-is
 *
 * Day-first is not a guess: these are Australian receipts, and MM/DD would be wrong on every one
 * where the day exceeds 12, so a single consistent reading is safer than a heuristic that flips
 * meaning mid-month. A genuinely impossible date (31/02) returns null rather than rolling over
 * into March.
 *
 * @api-declaration
 * parseReceiptDate(raw, timeZone) — ISO-8601 UTC string, or null if absent/unparseable
 * wallClockToInstant(y, mo, d, h, mi, s, timeZone) — the zone-aware core, exported for tests
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     [] (Intl tz data only)
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Local-vs-UTC offset in ms at a given instant, via the platform's tz database. */
function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));

  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  // Intl renders midnight as hour 24 in some locales/tz combinations.
  const hour = get('hour') === 24 ? 0 : get('hour');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return asUtc - utcMs;
}

/**
 * The instant at which the given wall-clock time occurs in `timeZone`. Two passes converge for
 * every real zone (the only instability is the hour repeated/skipped at a DST boundary, where the
 * first pass picks the earlier of the two valid instants).
 */
export function wallClockToInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date | null {
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = target;
  for (let pass = 0; pass < 3; pass += 1) {
    const offset = zoneOffsetMs(utc, timeZone);
    const next = target - offset;
    if (next === utc) break;
    utc = next;
  }
  const candidate = new Date(utc);
  if (Number.isNaN(candidate.getTime())) return null;

  // Reject rollovers (31/02 becoming 03/03) by formatting the instant back in the target zone.
  const check = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(candidate);
  const got = (type: string): number => Number(check.find((p) => p.type === type)?.value ?? NaN);
  const gotHour = got('hour') === 24 ? 0 : got('hour');
  if (got('year') !== year || got('month') !== month || got('day') !== day) return null;
  if (gotHour !== hour || got('minute') !== minute) return null;

  return candidate;
}

function normaliseYear(raw: number): number {
  if (raw >= 1000) return raw;
  return raw < 70 ? 2000 + raw : 1900 + raw;
}

export function parseReceiptDate(raw: string | null, timeZone: string): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;

  // Already absolute: an explicit Z or ±hh:mm offset means no local-zone interpretation is needed.
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  let year: number;
  let month: number;
  let day: number;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let ampm: string | undefined;

  const timePart = (rest: string): boolean => {
    const t = rest.match(/^[ T]?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!t) return true; // no time component is fine; midnight
    hour = Number(t[1]);
    minute = Number(t[2]);
    second = t[3] ? Number(t[3]) : 0;
    ampm = t[4]?.toLowerCase();
    return true;
  };

  // 2026-10-28 (ISO date-only)
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
    timePart(m[4]);
  } else if ((m = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(.*)$/))) {
    // 28/02/24 09:41 AM
    day = Number(m[1]);
    month = Number(m[2]);
    year = normaliseYear(Number(m[3]));
    timePart(m[4]);
  } else if ((m = text.match(/^(\d{1,2})\s*([A-Za-z]{3})[A-Za-z]*\s*(\d{2,4})(.*)$/))) {
    // 28OCT26 13:53
    day = Number(m[1]);
    const monthIndex = MONTHS.indexOf(m[2].toLowerCase());
    if (monthIndex < 0) return null;
    month = monthIndex + 1;
    year = normaliseYear(Number(m[3]));
    timePart(m[4]);
  } else if ((m = text.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{2,4})(.*)$/))) {
    // 28 OCT 26 (space-separated)
    day = Number(m[1]);
    const monthIndex = MONTHS.indexOf(m[2].toLowerCase());
    if (monthIndex < 0) return null;
    month = monthIndex + 1;
    year = normaliseYear(Number(m[3]));
    timePart(m[4]);
  } else {
    return null;
  }

  if (ampm) {
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const instant = wallClockToInstant(year, month, day, hour, minute, second, timeZone);
  return instant ? instant.toISOString() : null;
}
