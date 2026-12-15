// Proves the meal-plan view's week arithmetic: the week runs Sunday to Saturday, the slider steps
// whole weeks in both directions, and a read covers all seven days including the ones with nothing
// planned.
//
// These are the properties a person would notice immediately if they broke — the wrong Sunday, a
// week that skips a day at a month boundary, a label that reads "30 – 6 Nov" — and none of them
// need React or a browser. Node 22 strips types natively, so this loads the real source.
//
// Run: node scripts/verify-meal-plan-week.mjs   (from plugins/recipes/)

import {
  addDays,
  buildWeekDays,
  formatDateRange,
  formatDayHeading,
  formatWeekLabel,
  groupByDate,
  shiftWeek,
  weekStart,
} from '../ui/mealPlanViewFormat.ts';
import { formatDateRange as coreFormatDateRange } from '../../../frontend/src/lib/dateRange.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- the week starts on Sunday, whichever day you ask from ---
// 2026-11-18 is a Wednesday.
assert(weekStart('2026-11-18') === '2026-11-15', 'a Wednesday belongs to the week that began the Sunday before');
assert(weekStart('2026-11-15') === '2026-11-15', 'a Sunday is its own week start');
assert(weekStart('2026-11-21') === '2026-11-15', 'a Saturday still belongs to that same week');
assert(weekStart('2026-11-22') === '2026-11-22', 'the next day starts the next week');

// --- seven days, Sunday first, no gaps ---
{
  const days = buildWeekDays('2026-11-15');
  assert(days.length === 7, 'a week is seven days');
  assert(days[0] === '2026-11-15' && days[6] === '2026-11-21', 'from Sunday to Saturday');
  assert(
    days.every((day, index) => index === 0 || addDays(days[index - 1], 1) === day),
    'consecutive, with no day skipped',
  );
}

// --- stepping is whole weeks, so back-then-forward always lands where it started ---
{
  const next = shiftWeek('2026-11-18', 1);
  assert(next === '2026-11-22', 'forward one week is the next Sunday, not today plus seven');
  assert(shiftWeek('2026-11-18', -1) === '2026-11-08', 'back one week is the previous Sunday');
  assert(shiftWeek(next, -1) === '2026-11-15', 'and stepping back from next returns to this week');
}

// --- a week that straddles a month boundary labels both months ---
{
  // 2026-11-29 is a Sunday; its week ends Sat 5 Dec.
  const label = formatWeekLabel('2026-11-29');
  assert(label.includes('29') && label.includes('5'), 'the label names both ends of the week');
  assert(
    /29 Nov/.test(label) && /5 Dec/.test(label),
    'and names each end’s own month when the week spans two of them',
  );

  const sameMonth = formatWeekLabel('2026-11-15');
  assert(/15 – 21 Nov/.test(sameMonth), 'a week inside one month says the month once');
}

// --- day headings read as a weekday and a date, not an ISO string ---
{
  const heading = formatDayHeading('2026-11-18');
  assert(/Wed/.test(heading) && /18/.test(heading) && /Nov/.test(heading), 'a day heading names weekday, day and month');
  assert(!/2026-11-18/.test(heading), 'and never shows the stored Y-M-D form');
}

// --- entries bucket by day, and a day with nothing planned simply has no bucket ---
{
  const entries = [
    { planEntryId: 'a', plannedDate: '2026-11-16', mealLabel: null, mealName: 'Soup', recipeId: 'r1', targetServings: null },
    { planEntryId: 'b', plannedDate: '2026-11-15', mealLabel: 'Lunch', mealName: 'Toast', recipeId: 'r2', targetServings: null },
    { planEntryId: 'c', plannedDate: '2026-11-15', mealLabel: null, mealName: 'Roast', recipeId: 'r3', targetServings: null },
  ];
  const grouped = groupByDate(entries);
  assert(grouped.size === 2, 'two days have something planned');
  assert(grouped.get('2026-11-15').length === 2, 'both Sunday entries are on Sunday, in their own order');
  assert(
    [...grouped.keys()][0] === '2026-11-15',
    'dates come back sorted, so the view renders the week in order without re-sorting',
  );
}

// --- a timestamp-shaped plannedDate still lands on its own day -----------------------------
// The tool asks Postgres for Y-M-D text now, but the driver's DATE (and any older stored payload)
// arrives as an ISO timestamp. The week grid looks days up by their plain headings, so bucketing by
// the raw value silently produced seven empty days while every request succeeded.
{
  const entries = [
    { planEntryId: 'a', plannedDate: '2026-11-19T00:00:00.000Z', mealLabel: null, mealName: 'Risotto', recipeId: 'r1', targetServings: null },
    { planEntryId: 'b', plannedDate: '2026-11-20', mealLabel: null, mealName: 'Tacos', recipeId: 'r2', targetServings: null },
  ];
  const grouped = groupByDate(entries);
  assert([...grouped.keys()].every((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)), 'a timestamp key is reduced to its calendar day');
  assert(grouped.get('2026-11-19')?.length === 1, 'an entry sent as a timestamp is found under its day heading');
  assert(grouped.get('2026-11-20')?.length === 1, 'a plain date still buckets exactly as before');
}

// --- the two copies of the range formatter agree -------------------------------------------
// A package's UI cannot import core's `lib/` without the build's alias (and this suite loads the
// source directly), so the formatting exists twice: `plugins/recipes/ui/mealPlanViewFormat.ts` for
// the week slider, `frontend/src/lib/dateRange.ts` for the Shopping view's "covered 21–27 Nov". A
// copy is acceptable; drifting into two different sentences on two tabs is not. This is the guard.
{
  const cases = [
    ['2026-11-15', '2026-11-21'],
    ['2026-11-29', '2026-12-05'],
    ['2026-12-29', '2027-01-04'],
    ['2026-11-21', '2026-11-21'],
    ['2026-02-28', '2026-03-06'],
  ];
  for (const [from, to] of cases) {
    assert(
      formatDateRange(from, to) === coreFormatDateRange(from, to),
      `the package and core range formatters agree on ${from} → ${to} ("${formatDateRange(from, to)}")`,
    );
  }
}

if (process.exitCode) {
  console.error('\nmeal plan week verification FAILED');
  process.exit(1);
}
console.log('\nmeal plan week verification passed');
