// Proves the household-timezone default is a non-guess, and that no module has quietly put a
// regional zone back.
//
// Why this exists: a single regional zone used to be the fallback for `workspace_timezone` in nine
// places. A regional default fails in the worst possible direction — it is exactly right for the
// person who wrote it and silently wrong for everyone else, so nobody who could fix it ever sees
// the bug. UTC is the opposite: visibly wrong, immediately reported.
//
// Run: node orchestrator/scripts/verify-timezone-defaults.mjs   (after `npm run build`)

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_HOUSEHOLD_TIMEZONE, SETTING_NAMES } from '../dist/io/orchestratorSettings.js';
import { utcOffsetAt } from '../dist/util/zoneOffset.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const REPO = new URL('../..', import.meta.url).pathname;

// --- 1. the default itself ---------------------------------------------------------------
assert(
  DEFAULT_HOUSEHOLD_TIMEZONE === 'UTC',
  'the household-timezone fallback is UTC — a value that is visibly wrong rather than privately right',
);
assert(
  SETTING_NAMES.includes('workspace_timezone'),
  'workspace_timezone is still part of the settings vocabulary, so the default is a fallback and not a replacement',
);

// --- 2. the offset helper is zone- and date-sensitive ------------------------------------
// The point of removing `+08:00` was that a fixed offset cannot express a zone that observes DST.
// Sydney in February and Sydney in July differ by an hour; if these two ever agree, the lookup has
// been replaced by a constant again.
assert(utcOffsetAt('Australia/Sydney', '2026-02-02') === '+11:00', 'a summer date in a DST zone reports its daylight offset');
assert(utcOffsetAt('Australia/Sydney', '2026-07-20') === '+10:00', 'a winter date in the same zone reports its standard offset');
assert(utcOffsetAt('Asia/Singapore', '2026-02-02') === '+08:00', 'a zone without DST still reports the right offset');
assert(utcOffsetAt('UTC', '2026-02-02') === '+00:00', 'UTC is zero');
assert(utcOffsetAt('Asia/Kolkata', '2026-02-02') === '+05:30', 'a half-hour offset is preserved rather than rounded');
assert(
  utcOffsetAt('Not/AZone', '2026-02-02') === '+00:00',
  'an unknown zone degrades to UTC — a well-formed timestamp rather than a throw from a formatter',
);

// --- 3. no module outside the school adapter uses a regional zone as a fallback ----------
// The rule is narrower than "never mention a zone". A zone literal in a *description* is an
// example a person reads ("e.g. America/New_York"); a zone in a verification fixture is a
// deliberate input. The bug is a zone being the value the code falls back to — either beside
// `workspace_timezone`, or as a DEFAULT_*ZONE constant. The school adapter's `io/schoolConfig.ts` is
// allowed exactly one: it names the school the adapter is pointed at, which is a fact about that
// school rather than about the household.
//
// The adapter is a drop-in checkout (docs/external-plugins.md), so it is found through
// `plugins-ext/seqta` when that link exists and skipped when the checkout is not on this machine —
// the same rule the loader applies at boot.
const ALLOWED = new Set([
  'plugins/seqta/src/io/schoolConfig.ts',
  'plugins-ext/seqta/src/io/schoolConfig.ts',
]);
const REGIONAL = /["'`](?:Australia|America|Europe|Africa|Asia|Pacific)\/[A-Za-z_]+["'`]/;
const ZONE_CONST = /\bDEFAULT[A-Z_]*ZONE[A-Z_]*\s*=\s*["'`]/;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const path = join(dir, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) out.push(...walk(path));
    else if (/\.(?:ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

const roots = [
  join(REPO, 'orchestrator/src'),
  join(REPO, 'plugins'),
  join(REPO, 'plugins-ext'),
  join(REPO, 'frontend/src'),
].filter((path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
});

const offenders = [];
for (const file of roots.flatMap(walk)) {
  const relative = file.slice(REPO.length);
  if (ALLOWED.has(relative)) continue;
  const source = readFileSync(file, 'utf8');
  // Comments are stripped first: the comment explaining *why* the default is UTC names the zone it
  // argues against, and treating that as a violation would push the explanation out of the file.
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const line of stripped.split('\n')) {
    const isFallbackBesideTheSetting = line.includes('workspace_timezone') && REGIONAL.test(line);
    if (isFallbackBesideTheSetting || (ZONE_CONST.test(line) && REGIONAL.test(line))) {
      offenders.push(`${relative}: ${line.trim()}`);
    }
  }
}

assert(
  offenders.length === 0,
  `no module outside the school adapter falls back to a regional zone${
    offenders.length ? `:\n  ${offenders.join('\n  ')}` : ''
  }`,
);

// --- 4. the school adapter does read the deployment's own values -------------------------
// A documented env var that nothing reads was the original bug (`DIBBLER_SEQTA_BASE_URL`).
// The adapter is a drop-in package now, so its dist is reached through the checkout link. A machine
// without the checkout skips these two blocks rather than failing: the package is not part of the
// host's own build, and `npm run verify` must stay green on a host clone that never linked it.
const seqtaDist = [join(REPO, 'plugins', 'seqta'), join(REPO, 'plugins-ext', 'seqta')].find((dir) => {
  try {
    return statSync(join(dir, 'dist', 'index.js')).isFile();
  } catch {
    return false;
  }
});

if (!seqtaDist) {
  console.log('skip: the School package is not linked here; its adapter and manifest are its own repo\'s checks');
} else {
  const schoolConfigUrl = pathToFileURL(join(seqtaDist, 'dist', 'io', 'schoolConfig.js')).href;
  const config = await import(schoolConfigUrl);
  const custom = config.schoolConfig({
    DIBBLER_SEQTA_BASE_URL: 'https://parent.example.school/',
    DIBBLER_SEQTA_API_PREFIX: '/seqta/student/',
    DIBBLER_SCHOOL_TIMEZONE: 'Europe/London',
    DIBBLER_SCHOOL_TERM_DATES_URL: 'https://example.school/term-dates/',
    DIBBLER_SCHOOL_CALENDAR_CONFIG_URL: 'https://example.school/events.js',
  });
  assert(custom.baseUrl === 'https://parent.example.school', 'the portal base URL comes from the environment, trailing slash trimmed');
  assert(custom.apiPrefix === '/seqta/student/', 'the API prefix comes from the environment');
  assert(custom.timeZone === 'Europe/London', "the school's own zone comes from the environment");
  assert(custom.termDatesUrl === 'https://example.school/term-dates/', 'the term-dates address comes from the environment');
  assert(custom.calendarConfigUrl === 'https://example.school/events.js', 'the calendar-config address comes from the environment');

  const defaults = config.schoolConfig({});
  assert(defaults.baseUrl.startsWith('https://'), 'with nothing set, the adapter still has a usable default portal');
  assert(defaults.timeZone.includes('/'), 'and a default school zone, which the calendar reader needs');
  assert(config.portalUrl({ DIBBLER_SEQTA_BASE_URL: 'https://x.example' }) === 'https://x.example/', 'a notification link ends in a slash a person can tap');

  // --- 5. the adapter is still off by default ---------------------------------------------
  // Hardcoding this school is only defensible because a household that does not use it never loads
  // the package. If that ever flips, the hardcoding becomes somebody else's problem.
  const infoUrl = pathToFileURL(join(seqtaDist, 'dist', 'index.js')).href;
  const info = (await import(infoUrl)).info;
  assert(info.checkbox === true, 'the School package offers a checkbox');
  assert(info.enabledByDefault !== true, 'and is off unless a household turns it on');
}


if (process.exitCode) {
  console.error('\ntimezone default verification FAILED');
  process.exit(1);
}
console.log('\ntimezone default verification passed');
