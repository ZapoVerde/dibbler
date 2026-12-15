// Proves the Urge/Quotes prompt's idle-timeout bounds on the client side.
//
// The server clamps the value too; this is the copy the Settings field and the lock overlay use,
// and the rules have to agree:
//
//   1. The default is five minutes; blank or non-numeric input falls back to it.
//   2. 0 is a real value meaning "never re-lock".
//   3. Values round to whole minutes and clamp to 0..240.
//
// lib/privateSectionsLock.ts is pure, so Node 22's type-stripping loads the real source.
//
// Run: node scripts/verify-private-lock.mjs   (from frontend/)

import {
  DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES,
  MAX_PRIVATE_SECTIONS_IDLE_MINUTES,
  normalizePrivateSectionsIdleMinutes,
} from '../src/lib/privateSectionsLock.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

assert(DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES === 5, 'the private-section default is five minutes');
assert(normalizePrivateSectionsIdleMinutes('') === 5, 'a blank field falls back to the default');
assert(normalizePrivateSectionsIdleMinutes('nonsense') === 5, 'non-numeric input falls back to the default');
assert(normalizePrivateSectionsIdleMinutes(Number.NaN) === 5, 'NaN falls back to the default');
assert(normalizePrivateSectionsIdleMinutes(0) === 0, '0 is preserved, meaning never re-lock');
assert(normalizePrivateSectionsIdleMinutes(-5) === 0, 'a negative timeout clamps to 0');
assert(
  normalizePrivateSectionsIdleMinutes(999) === MAX_PRIVATE_SECTIONS_IDLE_MINUTES,
  'a huge timeout clamps to the maximum',
);
assert(normalizePrivateSectionsIdleMinutes(2.6) === 3, 'a fractional timeout rounds to whole minutes');
assert(normalizePrivateSectionsIdleMinutes('15') === 15, 'the stored string form parses');
