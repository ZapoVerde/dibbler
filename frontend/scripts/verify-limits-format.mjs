// Proves the Limits tab's display rules, which are the part a person reads and the part most likely
// to drift into reassurance: a verdict's words, the runways that must NOT be printed, and the reasons
// an answered provider still has no verdict.
//
// The module is pure and Node 22 strips types natively, so this loads the real source rather than a
// dist copy — same approach as verify-calendar-format.mjs.
//
// Run: node scripts/verify-limits-format.mjs   (from frontend/)

import {
  formatBalance,
  formatReset,
  formatUsd,
  levelLabel,
  levelTone,
  projectionSentence,
  runwaySentence,
  unknownReason,
} from '../src/components/usage/limitsFormat.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- verdict words ------------------------------------------------------------------------------

assert(levelLabel('comfortable') === 'Within limits', 'a comfortable verdict says so plainly');
assert(levelLabel('unknown') === 'Cannot tell', 'an unknown verdict says it cannot tell, never that it is fine');
assert(levelLabel('exhausted') === 'Exhausted', 'an exhausted meter says exhausted');
assert(levelTone('comfortable') === 'ok' && levelTone('unknown') === 'unknown', 'unknown has its own tone rather than reusing the healthy one');
assert(levelTone('over') === 'tight' && levelTone('exhausted') === 'over', 'the two bad tones are distinct');

// --- money --------------------------------------------------------------------------------------

assert(formatUsd(0.0042) === '$0.0042', 'a sub-cent cost keeps four decimals so it does not read as free');
assert(formatUsd(0) === '$0.00', 'a true zero reads as zero');
assert(formatUsd(1.5) === '$1.50', 'a dollar figure is two decimals');
assert(formatUsd(Number.NaN) === '—', 'an unparseable figure is an em dash, never NaN');
assert(formatBalance('USD', 12.3) === '$12.30', 'a USD balance is drawn with a dollar sign');
assert(formatBalance('CNY', 110) === 'CNY 110.00', 'a non-USD balance keeps its own currency rather than pretending to be dollars');

// --- reset instants -----------------------------------------------------------------------------

const now = new Date('2026-11-26T03:00:00.000Z');
assert(formatReset('2026-11-26T05:00:00.000Z', now) === 'in 2h 0m', 'a reset hours away reads as hours and minutes');
assert(formatReset('2026-11-26T03:20:00.000Z', now) === 'in 20m', 'a reset under an hour reads as minutes');
assert(formatReset('2026-11-29T05:00:00.000Z', now) === 'in 3d 2h', 'a reset days away reads as days and hours');
assert(formatReset('2026-11-26T01:00:00.000Z', now) === 'resetting now', 'a reset in the past says so rather than a negative duration');
assert(formatReset(null, now) === '—' && formatReset('not-a-date', now) === '—', 'a missing or invalid instant is an em dash');

// --- projections --------------------------------------------------------------------------------

const window = (projection) => ({
  id: 'weekly',
  label: 'Weekly',
  usedPercent: 40,
  limited: false,
  resetsAt: '2026-11-30T00:00:00.000Z',
  windowSeconds: 7 * 24 * 60 * 60,
  projection,
});

assert(
  projectionSentence(window({ percentAtReset: 72.4, percentPerDay: 4.1, assumedCycle: false })) ===
    'At this pace, 72% used by the reset.',
  'a projection is labelled as a projection and rounded to a percent',
);
assert(
  projectionSentence(window({ percentAtReset: 118, percentPerDay: 9, assumedCycle: false })) ===
    'At this pace it runs out before the reset — heading for 118%.',
  'a projection past the allowance says it runs out, not merely "118% used"',
);
assert(projectionSentence(window(null)) === null, 'no projection produces no sentence rather than a zero');

// --- runways ------------------------------------------------------------------------------------

assert(runwaySentence({ level: 'watch', windowId: null, projectedPercent: null, runwayDays: null }) === null, 'an unknown runway prints nothing — never "infinite"');
assert(
  runwaySentence({ level: 'tight', windowId: null, projectedPercent: null, runwayDays: 0.4 }) ===
    'Under a day of headroom at the current rate.',
  'a sub-day runway says under a day',
);
assert(
  runwaySentence({ level: 'watch', windowId: null, projectedPercent: null, runwayDays: 21 }) ===
    'About 21 days of headroom at the current rate.',
  'a multi-day runway rounds to whole days',
);
assert(
  runwaySentence({ level: 'watch', windowId: null, projectedPercent: null, runwayDays: 1 }) ===
    'About 1 day of headroom at the current rate.',
  'a one-day runway is singular',
);

// --- why an answered provider still has no verdict ----------------------------------------------

const provider = (overrides) => ({
  id: 'deepseek',
  label: 'DeepSeek',
  state: 'ok',
  plan: null,
  windows: [],
  balance: null,
  spend: null,
  cap: null,
  assessment: { level: 'unknown', windowId: null, projectedPercent: null, runwayDays: null },
  local: null,
  reason: null,
  ...overrides,
});

assert(
  unknownReason(provider({ balance: { currency: 'CNY', total: 110, granted: 0, toppedUp: 110 } })).includes('does not convert currencies'),
  'a non-USD balance explains that no conversion was made rather than leaving the verdict unexplained',
);
assert(
  unknownReason(
    provider({ balance: { currency: 'USD', total: 10, granted: 0, toppedUp: 10 }, local: { calls: 5, costUsd: 0, dailyUsd: 0, lookbackDays: 30 } }),
  ).includes('no burn rate'),
  'a balance with no recorded burn rate says exactly that',
);
assert(
  unknownReason(provider({ spend: { dailyUsd: 1, weeklyUsd: 2, monthlyUsd: 3 }, cap: null })).includes('no spending ceiling'),
  'a spend history under an uncapped key says there is nothing limiting it',
);
assert(
  unknownReason(provider({ windows: [window(null)], assessment: { level: 'comfortable', windowId: 'weekly', projectedPercent: 40, runwayDays: null } })) === null,
  'a provider with a real window and a real verdict gets no extra explanation',
);
assert(
  unknownReason(provider({ state: 'error', reason: 'the saved key was rejected by the provider' })) === null,
  'an error card carries its own reason and does not also get the unknown explanation',
);
