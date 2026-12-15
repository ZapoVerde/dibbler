/**
 * @stamp 2026-11-12
 * @file orchestrator/src/util/zoneOffset.ts
 * @architectural-role Pure Function — the UTC offset an IANA zone is on, at a given date
 * @description
 * Three places need to turn a wall-clock date in a named zone into an absolute instant, and before
 * this they each did it differently: `io/vision/parseReceiptDate.ts` has an internal copy it uses
 * while converging a date, the School package hardcoded `+08:00` because its school happens to be in
 * a zone without DST (so the shortcut held), and `util/nextOccurrence.ts` inlines a variant of the same
 * guess-and-correct loop.
 *
 * The hardcoded offset is the one worth removing. It is correct exactly until the subject of the
 * data is somewhere that observes DST, at which point a calendar date an hour out is silently
 * wrong — the failure mode nobody reports because it looks like a display bug. Asking the IANA
 * database costs one `Intl.DateTimeFormat` call and is right by construction.
 *
 * `longOffset` renders exactly what is needed (`GMT+08:00`, `GMT-05:00`, `GMT+05:30`, and
 * `GMT+11:00` for a zone in daylight time on that date), so this is a parse, not arithmetic. The
 * output is the `±hh:mm` fragment an ISO 8601 timestamp wants.
 *
 * @api-declaration
 * utcOffsetAt(timeZone, date?) — the `±hh:mm` offset for an IANA zone at (or on) that date;
 *   `+00:00` when the zone or date is unusable, so a caller has a well-formed timestamp rather than
 *   a malformed one
 *
 * @contract
 *   assertions:
 *     purity:          pure (Intl only; reads no clock unless no date is supplied)
 *     state_ownership: []
 *     external_io:     []
 */

/** Thrown away rather than formatted: `longOffset` only needs a date that falls in the right
 *  daylight-saving regime, and `Date.UTC` of a bare `YYYY-MM-DD` is midnight UTC on that day. */
function instantFor(date: Date | string | undefined): Date {
  if (date === undefined) return new Date();
  if (date instanceof Date) return date;
  // A bare calendar date is anchored at UTC midnight deliberately: the offset being asked for is
  // "what is this zone on that day", and UTC midnight is within a few hours of local midnight for
  // every zone that matters here. A DST transition happens at 02:00–03:00 local, well after it.
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(date);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

export function utcOffsetAt(timeZone: string, date?: Date | string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
      year: 'numeric',
    }).formatToParts(instantFor(date));
    const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
    // `longOffset` guarantees a `GMT±hh:mm` shape. Zones with no offset at all would render bare
    // "GMT", which the pattern below rejects in favour of the explicit zero.
    const match = /GMT([+-]\d{2}:\d{2})$/.exec(raw);
    return match?.[1] ?? '+00:00';
  } catch {
    // An unknown zone throws RangeError. A caller that got here has a configuration problem, and a
    // malformed timestamp would fail further away; UTC keeps the row writable and honest.
    return '+00:00';
  }
}
