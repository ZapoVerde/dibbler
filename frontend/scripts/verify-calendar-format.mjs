// Proves the calendar's household-zone conversions hold without the browser's own zone being
// involved. The bug this catches: `new Date(`${date}T${time}`).toISOString()` reads a typed wall
// clock in whatever zone the browser happens to be in, so an event added away from the household
// zone stored the wrong instant. `zonedDateTimeToInstant` (calendarViewFormat.ts) reads it in the
// household zone instead.
//
// These assertions are written against fixed zones and fixed dates, and they pass no matter what
// TZ the process runs under — the helper never consults the ambient zone. Run the script under a
// deliberately wrong TZ (TZ=Asia/Tokyo) and it still passes; that is the property.
//
// The module is pure and Node 22 strips types natively, so this loads the real source rather than
// a dist copy — same approach as verify-shopping-provenance.mjs.
//
// Run: node scripts/verify-calendar-format.mjs   (from frontend/)

import { addDays, isoDateInZone, zonedDateTimeToInstant } from '../src/views/calendarViewFormat.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- a plain winter/summer wall clock in a zone that observes DST ---
assert(
  zonedDateTimeToInstant('2026-07-15', '09:00', 'America/New_York') === '2026-07-15T13:00:00.000Z',
  'summer wall clock in New York is EDT (UTC-4)',
);
assert(
  zonedDateTimeToInstant('2026-01-15', '09:00', 'America/New_York') === '2026-01-15T14:00:00.000Z',
  'winter wall clock in New York is EST (UTC-5)',
);

// --- a half-hour offset, which the minute arithmetic has to keep ---
assert(
  zonedDateTimeToInstant('2026-07-15', '09:00', 'Asia/Kolkata') === '2026-07-15T03:30:00.000Z',
  'a +05:30 zone keeps its half hour',
);
assert(
  zonedDateTimeToInstant('2026-07-15', '09:00', 'Australia/Adelaide') === '2026-07-14T23:30:00.000Z',
  'a +09:30 zone can land the instant on the previous UTC day',
);

// --- DST edges: the iteration settles the offset that is actually in force ---
assert(
  zonedDateTimeToInstant('2026-03-08', '09:00', 'America/New_York') === '2026-03-08T13:00:00.000Z',
  'the morning after spring-forward is already EDT',
);
assert(
  zonedDateTimeToInstant('2026-03-08', '01:30', 'America/New_York') === '2026-03-08T06:30:00.000Z',
  'a wall clock before the spring-forward gap is still EST',
);
assert(
  zonedDateTimeToInstant('2026-11-01', '09:00', 'America/New_York') === '2026-11-01T14:00:00.000Z',
  'the morning of fall-back is already EST',
);
assert(
  zonedDateTimeToInstant('2026-10-31', '22:00', 'America/New_York') === '2026-11-01T02:00:00.000Z',
  'a wall clock just before fall-back stays EDT',
);

// --- midnight is not read as hour 24 ---
assert(
  zonedDateTimeToInstant('2026-07-15', '00:00', 'America/New_York') === '2026-07-15T04:00:00.000Z',
  'midnight wall clock converts to the same day, not the next one',
);

// --- the converted instant reads back as the wall clock it was typed as ---
{
  const zones = ['UTC', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Pacific/Auckland'];
  for (const zone of zones) {
    const instant = zonedDateTimeToInstant('2026-06-10', '14:45', zone);
    assert(
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(instant)) === '14:45',
      `round trip through ${zone} shows the same 14:45 wall clock`,
    );
    assert(isoDateInZone(new Date(instant), zone) === '2026-06-10', `round trip through ${zone} stays on 10 June`);
  }
}

// --- the day-arithmetic neighbours the helper relies on still hold ---
assert(addDays('2026-12-31', 1) === '2027-01-01', 'addDays crosses a year boundary');
assert(addDays('2026-03-08', 1) === '2026-03-09', 'addDays is unaffected by a DST date');

if (process.exitCode) {
  console.error('\ncalendar format verification FAILED');
  process.exit(1);
}
console.log('\ncalendar format verification passed');
