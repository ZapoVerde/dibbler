// Proves the scheduling arithmetic on its own, with no database and no dispatcher: four schedule
// kinds, the cron grammar's rejections, Vixie's day-of-month/day-of-week rule, and both DST edges.
//
// This is the tier the two dispatchers lean on. `plugins/temporal/scripts/verify-temporal.mjs` proves
// a job created through the tool stores the right fields and fires; this proves the numbers those
// fields turn into are right, including the cases a live deployment would only hit twice a year.

import {
  parseCron,
  cronMatchesDay,
  nextCronOccurrence,
  nextIntervalOccurrence,
} from '../dist/util/cronSchedule.js';
import { nextScheduledRun, describeSchedule } from '../dist/util/scheduleNext.js';
import { nextDailyOccurrence } from '../dist/util/nextOccurrence.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function assertThrows(fn, pattern, message) {
  try {
    fn();
  } catch (err) {
    assert(pattern.test(String(err)), `${message} — threw: ${String(err).slice(0, 160)}`);
    return;
  }
  assert(false, `${message} — did not throw`);
}

// --- the grammar: what parses, and what is refused with a message naming the field ---
{
  const s = parseCron('*/15 9-17 * * 1-5');
  assert(s.minutes.join(',') === '0,15,30,45', 'a step over a full range expands to every 15th minute');
  assert(s.hours.join(',') === '9,10,11,12,13,14,15,16,17', 'a numeric range expands inclusively');
  assert(s.daysOfWeek.join(',') === '1,2,3,4,5', 'a weekday range expands inclusively');
  assert(s.daysOfMonth === null && s.months === null, 'a bare * is recorded as "no restriction", not as every value');

  assert(parseCron('0 0 1 jan *').months.join(',') === '1', 'a three-letter month name is accepted');
  assert(parseCron('0 0 * * mon').daysOfWeek.join(',') === '1', 'a three-letter weekday name is accepted');
  assert(parseCron('5,10,20 * * * *').minutes.join(',') === '5,10,20', 'an explicit list is kept in order');

  assertThrows(() => parseCron('* * * *'), /has 4 fields; five are required/, 'four fields is refused');
  assertThrows(() => parseCron('60 * * * *'), /minute 60 is outside 0-59/, 'an out-of-range value names the field and the range');
  assertThrows(() => parseCron('* * * * 7'), /day-of-week 7 is outside 0-6/, 'day-of-week 7 is refused rather than aliased to Sunday');
  assertThrows(() => parseCron('*/0 * * * *'), /step "0"/, 'a zero step is refused');
  assertThrows(() => parseCron('5-1 * * * *'), /runs backwards/, 'a backwards range is refused');
  assertThrows(() => parseCron('a * * * *'), /not a valid minute/, 'a non-numeric value is refused');
}

// --- Vixie's dom/dow rule: both unrestricted means every day, both restricted means either ---
{
  const everyDay = parseCron('0 0 * * *');
  assert(cronMatchesDay(everyDay, 2026, 11, 25), 'two unrestricted fields match any day');

  const onlyDow = parseCron('0 0 * * 1');
  assert(cronMatchesDay(onlyDow, 2026, 11, 30), 'a Monday matches a Monday-only expression');
  assert(!cronMatchesDay(onlyDow, 2026, 11, 25), 'a Wednesday does not');

  const onlyDom = parseCron('0 0 1 * *');
  assert(cronMatchesDay(onlyDom, 2026, 12, 1), 'the first of the month matches');
  assert(!cronMatchesDay(onlyDom, 2026, 12, 2), 'the second does not');

  // Both restricted: "the 1st OR any Monday" — the rule people get wrong.
  const both = parseCron('0 0 1 * 1');
  assert(cronMatchesDay(both, 2026, 12, 1), 'a restricted day-of-month matches on its own');
  assert(cronMatchesDay(both, 2026, 11, 30), 'a restricted day-of-week matches on its own');
  assert(!cronMatchesDay(both, 2026, 11, 25), 'a day matching neither is excluded');

  const monthBound = parseCron('0 0 * 3 *');
  assert(cronMatchesDay(monthBound, 2027, 3, 15) && !cronMatchesDay(monthBound, 2027, 4, 15), 'the month field bounds the day match');
}

// --- next occurrence: weekly, monthly, business-hours, and a "never" that is refused not hung ---
{
  const weekly = nextCronOccurrence('0 9 * * 1', 'America/New_York', new Date('2026-11-25T00:00:00Z'));
  assert(weekly.toISOString() === '2026-11-30T14:00:00.000Z', 'Monday 09:00 New York from a Wednesday lands the following Monday');

  const monthly = nextCronOccurrence('0 8 1 * *', 'UTC', new Date('2026-11-25T00:00:00Z'));
  assert(monthly.toISOString() === '2026-12-01T08:00:00.000Z', 'first-of-month from mid-November lands 1 December');

  const business = nextCronOccurrence('*/30 9-17 * * 1-5', 'Asia/Singapore', new Date('2026-11-25T00:00:00Z'));
  assert(business.toISOString() === '2026-11-25T01:00:00.000Z', '09:00 Singapore is 01:00 UTC (UTC+8, no DST)');

  const sameDay = nextCronOccurrence('0 9 * * *', 'UTC', new Date('2026-11-25T08:59:30Z'));
  assert(sameDay.toISOString() === '2026-11-25T09:00:00.000Z', 'a slot 30 seconds away is found');
  const past = nextCronOccurrence('0 9 * * *', 'UTC', new Date('2026-11-25T09:00:00Z'));
  assert(past.toISOString() === '2026-11-26T09:00:00.000Z', 'a slot exactly at `after` is not returned again — strictly after');

  assertThrows(() => nextCronOccurrence('0 0 31 2 *', 'UTC', new Date('2026-01-01T00:00:00Z')), /never matches/, '31 February is refused after a bounded scan rather than looping');
  assertThrows(() => nextCronOccurrence('0 0 30 2 *', 'UTC', new Date('2026-01-01T00:00:00Z')), /never matches/, '30 February likewise');
  // 29 February only exists in a leap year, so the four-year scan must reach one.
  const leap = nextCronOccurrence('0 12 29 2 *', 'UTC', new Date('2026-01-01T00:00:00Z'));
  assert(leap.toISOString() === '2028-02-29T12:00:00.000Z', 'a leap-day expression finds the next leap year inside the scan window');
}

// --- DST: a skipped wall clock is skipped, a repeated one fires once ---
{
  // 2026-03-08 02:30 America/New_York does not exist.
  const skipped = nextCronOccurrence('30 2 * * *', 'America/New_York', new Date('2026-03-07T12:00:00Z'));
  assert(skipped.toISOString() === '2026-03-09T06:30:00.000Z', 'the spring-forward day has no 02:30 firing; the next day does');

  // 2026-11-01 01:30 America/New_York happens twice.
  const first = nextCronOccurrence('30 1 * * *', 'America/New_York', new Date('2026-11-01T00:00:00Z'));
  assert(first.toISOString() === '2026-11-01T05:30:00.000Z', 'the first 01:30 on fall-back day is the EDT occurrence');
  const second = nextCronOccurrence('30 1 * * *', 'America/New_York', first);
  assert(second.toISOString() === '2026-11-02T06:30:00.000Z', 'the repeated hour does not fire a second time that day');

  const daily = nextDailyOccurrence('08:30', 'America/New_York', new Date('2026-03-09T00:00:00Z'));
  assert(daily.toISOString() === '2026-03-09T12:30:00.000Z', 'the daily vocabulary still tracks the offset shift');
}

// --- intervals: phase-preserving, so an outage produces one catch-up run not a burst ---
{
  const anchor = new Date('2026-11-25T00:00:00Z');
  const next = nextIntervalOccurrence(anchor, 3600, new Date('2026-11-25T02:30:00Z'));
  assert(next.toISOString() === '2026-11-25T03:00:00.000Z', 'an hourly interval advances to the next whole hour from its anchor');

  // A five-hour outage on an hourly job: the next instant is one slot ahead, not five.
  const afterOutage = nextIntervalOccurrence(anchor, 3600, new Date('2026-11-25T05:00:00Z'));
  assert(afterOutage.toISOString() === '2026-11-25T06:00:00.000Z', 'every missed slot is skipped, never burst on catch-up');

  assert(nextIntervalOccurrence(anchor, 900, new Date('2026-11-25T00:00:00Z')).toISOString() === '2026-11-25T00:15:00.000Z', 'a quarter-hour interval advances one period');
  assertThrows(() => nextIntervalOccurrence(anchor, 0, new Date()), /positive number/, 'a zero interval is refused');

  const future = nextScheduledRun(
    { kind: 'interval', intervalSeconds: 3600, anchorAt: new Date('2026-11-26T00:00:00Z'), timezone: 'UTC' },
    new Date('2026-11-25T00:00:00Z'),
  );
  assert(future.toISOString() === '2026-11-26T00:00:00.000Z', 'a job whose anchor is still ahead fires first at the anchor, not one interval past it');
}

// --- the union: every kind resolves, and 'once' says it never recurs ---
{
  assert(nextScheduledRun({ kind: 'once', nextRunAt: new Date('2026-11-25T09:00:00Z') }, new Date()) === undefined, "'once' reports no next run — the caller keeps its stored instant");
  assert(
    nextScheduledRun({ kind: 'daily', timeOfDay: '07:00', timezone: 'UTC' }, new Date('2026-11-25T08:00:00Z')).toISOString()
      === '2026-11-26T07:00:00.000Z',
    "'daily' resolves through the daily vocabulary",
  );

  assert(describeSchedule({ kind: 'cron', cronExpression: '0 9 * * 1', timezone: 'Europe/Berlin' }) === 'cron "0 9 * * 1" Europe/Berlin', 'a cron description repeats the expression rather than paraphrasing it');
  assert(describeSchedule({ kind: 'daily', timeOfDay: '07:30', timezone: 'UTC' }) === 'daily at 07:30 UTC', 'a daily description names the time and zone');
  assert(describeSchedule({ kind: 'interval', intervalSeconds: 21600, anchorAt: new Date(), timezone: 'UTC' }) === 'every 6 hours', 'an interval description is human-readable');
  assert(describeSchedule({ kind: 'interval', intervalSeconds: 90, anchorAt: new Date(), timezone: 'UTC' }) === 'every 90 seconds', 'a sub-minute-multiple interval says seconds');
}

if (process.exitCode) {
  console.error('\nschedule arithmetic verification FAILED');
  process.exit(1);
}
console.log('\nschedule arithmetic verification passed');
