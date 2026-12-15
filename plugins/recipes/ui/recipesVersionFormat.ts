/**
 * @file plugins/recipes/ui/recipesVersionFormat.ts
 * @stamp 2026-12-01
 * @architectural-role Pure Function — the dates and counts a version list shows, in the workspace's zone
 * @description
 * A version's date is a day in the workspace's timezone, not the browser's and not the server's. The
 * same rule `mealPlanViewFormat.ts` follows for the plan, and for the same reason: a member in Singapore
 * opening a version created at 23:30 UTC should see the day it happened, not tomorrow.
 *
 * `madeOn` is already a Y-M-D string from the tool (`to_char` server-side), so nothing here parses a
 * timestamp. What it does is turn "2026-11-30" into "30 Nov" and decide whether that is "today" for
 * the badge — and, for a batch logged after the fact, whether to say so ("made 30 Nov, logged 2 Dec").
 *
 * The counts read as one sentence because that is the comparison that matters: "planned 6 · made 3"
 * is a fact about an install rather than about a recipe, and splitting it across two labels loses
 * exactly that.
 *
 * @api-declaration
 *   versionLabel(versionNo, name) — "v2 · Fennel", or "v2"
 *   isoDayInZone(date, timeZone) — the Y-M-D day of an instant in the deployment zone
 *   formatDay(isoDate) — "30 Nov"
 *   formatDayLong(isoDate) — "Sun 30 Nov"
 *   isToday(isoDate, today) — whether a day is the workspace's today
 *   madeLabel(batchCount) — "made 3×", or "not made yet"
 *   plannedVsMade(plannedCount, madeCount) — "planned 6 · made 3"; just one side when the other is 0
 *   loggedLaterText(madeOn, loggedOn) — "logged 2 days later", or null when they are the same day
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/**
 * What a version is called. The number always; the name when there is one, after a middle dot, so the
 * two read as one label rather than "Fennel (2)". A copy of `recipeVersion.ts`'s function, duplicated
 * rather than imported because a package's `ui/` may not reach into its own `src/` across that seam
 * (verify-plugin-ui.mjs rule 1) — the two are one line and both are covered by a check.
 */
export function versionLabel(versionNo: number, name: string | null): string {
  return name ? `v${versionNo} · ${name}` : `v${versionNo}`;
}

export function isoDayInZone(date: Date, timeZone: string): string {
  // en-CA formats as Y-M-D, which is the same trick mealPlanViewFormat uses on the server's own dates.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** Same arithmetic as the meal plan's: a plain date, anchored to UTC so no local offset creeps in. */
function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function formatDay(isoDate: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

export function formatDayLong(isoDate: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

export function isToday(isoDate: string, today: string): boolean {
  return isoDate === today;
}

export function madeLabel(batchCount: number): string {
  if (batchCount === 0) return 'not made yet';
  return `made ${batchCount}×`;
}

/**
 * The two counts side by side. A zero on either side is dropped rather than printed as "planned 0 ·
 * made 3" — a version made three times that was never planned is not a failure, and the missing half
 * says so more clearly than a zero does.
 */
export function plannedVsMade(plannedCount: number, madeCount: number): string {
  const parts: string[] = [];
  if (plannedCount > 0) parts.push(`planned ${plannedCount}×`);
  if (madeCount > 0) parts.push(`made ${madeCount}×`);
  return parts.join(' · ');
}

/** A batch written up after the fact says so, because "made 30 Nov, logged 2 Dec" is honest about
 *  memory in a way a single date cannot be. Null when they agree. */
export function loggedLaterText(madeOn: string, loggedOn: string): string | null {
  if (madeOn === loggedOn) return null;
  // Count whole days; a same-day but different-string case cannot happen with Y-M-D inputs.
  let days = 0;
  let cursor = madeOn;
  while (cursor < loggedOn && days < 400) {
    cursor = addDays(cursor, 1);
    days += 1;
  }
  if (days === 0) return null;
  return `logged ${days} ${days === 1 ? 'day' : 'days'} later`;
}
