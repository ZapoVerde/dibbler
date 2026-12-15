/**
 * @file frontend/src/lib/dateRange.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — an inclusive date span as one readable string
 * @description
 * Two surfaces now say "which days does this cover": the Meal Plans week slider (Sun–Sat) and the
 * Shopping view's report of what a generation run covered (a rolling seven days, which is *not* a
 * calendar week). Both need the same formatting, and a second copy would drift into saying
 * "29 Nov – 5 Dec" on one tab and "29 Nov – 5 December" on the other.
 *
 * It lives in `lib/` rather than in a view because a package's UI may import `lib/` and a core view
 * may import it, while neither may import the other. That is the same reason `pluginUiTypes.ts` and
 * `viewTitleBarMeta.ts` are here.
 *
 * Day strings are Y-M-D and are read as fixed UTC instants: by the time one exists the deployment
 * zone conversion has already happened, so any further conversion could only shift it to a
 * neighbouring day. The month and year are spelled out at the end rather than repeated when both
 * ends share them, because "15 – 21 Nov 2026" is what a person says.
 *
 * @api-declaration
 * formatDateRange(from, to) — "15 – 21 Nov 2026", "29 Nov – 5 Dec 2026", "29 Dec 2026 – 4 Jan 2027"
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

function dayParts(isoDate: string): { day: string; month: string; year: string } {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return {
    day: date.toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric' }),
    month: date.toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short' }),
    year: date.toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric' }),
  };
}

export function formatDateRange(from: string, to: string): string {
  const start = dayParts(from);
  const end = dayParts(to);
  if (from === to) return `${start.day} ${start.month} ${start.year}`;
  if (start.month === end.month && start.year === end.year) {
    return `${start.day} – ${end.day} ${end.month} ${end.year}`;
  }
  if (start.year === end.year) return `${start.day} ${start.month} – ${end.day} ${end.month} ${end.year}`;
  return `${start.day} ${start.month} ${start.year} – ${end.day} ${end.month} ${end.year}`;
}
