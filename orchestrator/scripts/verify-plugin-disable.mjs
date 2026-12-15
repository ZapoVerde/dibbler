// Proves the disabled path through loadPlugins: a package in the `disabled` set contributes no
// tools and starts no background jobs, but is still imported (it must be, for `info`) and still
// registers its setting/credential names.
//
// That last clause is the one worth a test, because it is invisible and load-bearing: a credential
// stored before the package was disabled is constrained by an FK onto the registry the loader
// writes at boot (db/migrations/0113). Skipping registration for a disabled package would turn
// every already-stored value into an FK violation the first time anything touched it.
//
// Uses the real plugins/ directory and the real loader, with fakes only at the I/O boundary, the
// same shape as verify-plugin-manifest.mjs.
//
// Run: node orchestrator/scripts/verify-plugin-disable.mjs   (after `npm run build`)

import { loadPlugins, scanPluginInfos } from '../dist/orchestrator/pluginLoader.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { isDropIn, isInstalled, skip } from './plugin-roots.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// Both roots, so a drop-in checkout linked into plugins-ext is put through the same enablement
// path a host-owned package is (docs/external-plugins.md).
const pluginsDir = [
  new URL('../../plugins', import.meta.url).pathname,
  new URL('../../plugins-ext', import.meta.url).pathname,
];

/** Records the registry inserts keyRegistry makes, so "a disabled package still registers its names"
 *  is checkable rather than asserted. */
function createFakePool() {
  const registryInserts = [];
  return {
    registryInserts,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          const match = sql.match(/^insert into (setting_keys|credential_names|user_credential_names|user_integration_setting_keys)/);
          if (match) {
            registryInserts.push({ table: match[1], params });
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const deps = (pool) => ({
  llm: { complete: async () => ({ content: '', toolCalls: [] }), listModels: async () => [] },
  embeddings: { name: 'stub', dimension: 8, embed: async (texts) => texts.map(() => []) },
  cipher: { encrypt: (v) => v, decrypt: (v) => v },
  db: createPostgresClient(pool),
  credentials: { list: async () => [], resolve: async () => undefined, set: async () => {} },
  settings: { get: async () => undefined, set: async () => {} },
  userCredentials: {
    resolve: async () => undefined,
    resolveWithMeta: async () => undefined,
    list: async () => [],
    listUsersWith: async () => [],
    set: async () => {},
    delete: async () => {},
  },
  userIntegrationSettings: { get: async () => undefined, set: async () => {}, delete: async () => {}, list: async () => [] },
  userIntegrations: {
    gmail: async () => undefined,
    googleCalendar: async () => undefined,
    notion: async () => undefined,
  },
});

// --- baseline: nothing disabled --------------------------------------------------------------
const baselinePool = createFakePool();
const baseline = await loadPlugins(pluginsDir, deps(baselinePool), { startBackgroundJobs: false });
const baselineNames = new Set(baseline.map((tool) => tool.definition.name));
assert(baseline.length > 0, `the baseline registers tools (${baseline.length})`);

// --- disabling one package removes exactly its tools -----------------------------------------
const disabledPool = createFakePool();
const discovered = [];
const withDisabled = await loadPlugins(pluginsDir, deps(disabledPool), {
  startBackgroundJobs: false,
  disabled: new Set(['github']),
  onDiscovered: (plugin) => discovered.push(plugin),
});

const afterNames = new Set(withDisabled.map((tool) => tool.definition.name));
const removed = [...baselineNames].filter((name) => !afterNames.has(name));
const added = [...afterNames].filter((name) => !baselineNames.has(name));

assert(added.length === 0, 'disabling a package adds no tools');
assert(removed.length === 21, `exactly the GitHub package's 21 tools disappear (got ${removed.length})`);
assert(!afterNames.has('github_list_repos'), 'a GitHub tool is gone by name');
assert(afterNames.has('create_note'), 'a different package is untouched');
// The Library tools live in Books, a drop-in checkout since its extraction: on a clone without that
// link there is no second package to prove untouched, so it is skipped rather than failed.
if (isInstalled('books')) {
  assert(afterNames.has('search_library'), 'a different package is untouched — the Library tools live in Books, which is still enabled');
} else {
  skip('books', 'a different package is untouched while one is disabled');
}

// --- the discovery callback reports both states ----------------------------------------------
const github = discovered.find((plugin) => plugin.info.id === 'github');
assert(github !== undefined, 'a disabled package is still reported to the discovery callback — the UI needs to list it');
assert(github?.disabled === true, 'the callback marks it disabled');
assert(github?.toolNames.length === 0, 'a disabled package contributes no tool names');
assert(github?.hasJobs === false, 'GitHub has no background jobs');

const notes = discovered.find((plugin) => plugin.info.id === 'notes');
assert(notes !== undefined && notes.disabled === false, 'an enabled package is reported as enabled');
assert(notes.toolNames.length === 5, 'an enabled package reports its five tool names');

// --- the load-bearing bit: names still register for a disabled package -----------------------
const githubRegistry = disabledPool.registryInserts.filter((insert) =>
  insert.params.some((param) => param === 'github'),
);
assert(githubRegistry.length > 0, 'a disabled package still registers its setting/credential names — stored values stay valid');

// --- all add-ons disabled leaves the core packages alone -------------------------------------
// Kept as an explicit list rather than derived from the manifests: this check is the boundary's
// baseline, and deriving it from the thing under test would make a package that forgot to declare
// `checkbox` look like core.
const addOnIds = [
  'books',
  'chat-muse',
  'chess-openings',
  'email',
  'github',
  'goals',
  'google-drive',
  'manga',
  'notifications',
  'notion',
  'pc-door',
  'postmortems',
  'quotes',
  'recipes',
  'records',
  'seqta',
  'shopping-analytics',
  'transit',
  'us-expat-tax',
  'weather',
  'web',
  'whatsapp',
];
// The list is explicit on purpose, but it rotted once — it still named `library`, an id no package
// has had since 0120 absorbed it, while missing three real add-ons (chat-muse, notion and the
// chess-openings scaffold). A stale entry disables nothing, so "all add-ons off" was quietly
// testing less than it claimed. Compare it against the manifests so the next drift fails here.
{
  const declaredAddOns = (await scanPluginInfos(pluginsDir))
    .filter((pkg) => pkg.checkbox === true)
    .map((pkg) => pkg.id)
    .sort();
  // A drop-in checkout that is not linked on this machine declares nothing, so it cannot appear in
  // `declaredAddOns` — but it must still be on the list, because "all add-ons off" means all of
  // them. Skips are named rather than silently dropped, so a green run says which packages it did
  // not get to check. An id in neither root and not a known drop-in still fails: that is the
  // `library` rot this comparison exists to catch.
  const absent = addOnIds.filter((id) => {
    if (isInstalled(id)) return false;
    assert(isDropIn(id), `the all-off list names "${id}", which is neither installed nor a known drop-in checkout — the name has rotted`);
    skip(id, 'the all-off list disables it');
    return true;
  });
  const expected = addOnIds.filter((id) => !absent.includes(id)).sort();
  assert(
    expected.join(',') === declaredAddOns.join(','),
    `the all-off list is exactly the packages that declare a checkbox` +
      (expected.join(',') === declaredAddOns.join(',')
        ? ''
        : ` — listed only: ${expected.filter((id) => !declaredAddOns.includes(id)).join(', ') || 'none'};` +
          ` declared only: ${declaredAddOns.filter((id) => !expected.includes(id)).join(', ') || 'none'}`),
  );
}

const allOffPool = createFakePool();
const allOff = await loadPlugins(pluginsDir, deps(allOffPool), {
  startBackgroundJobs: false,
  disabled: new Set(addOnIds),
});
const allOffNames = new Set(allOff.map((tool) => tool.definition.name));
assert(allOffNames.has('create_note'), 'with every add-on off, core packages still register');
assert(allOffNames.has('get_lists'), 'lists still registers — it is core, not an add-on');
if (isInstalled('books')) {
  assert(!allOffNames.has('search_library'), 'the library add-on is off');
}
assert(
  !allOffNames.has('list_goals') && !allOffNames.has('list_postmortems') && !allOffNames.has('list_quotes'),
  'the three Habits-section packages leave nothing behind — the workspace would otherwise offer four dead tabs',
);
assert(!allOffNames.has('send_push_notification') && !allOffNames.has('search_email'), 'no add-on tool survives');

// --- the scan pass agrees with the load pass about ids ---------------------------------------
const scanned = await scanPluginInfos(pluginsDir);
const scannedIds = new Set(scanned.map((pkg) => pkg.id));
for (const plugin of discovered) {
  assert(scannedIds.has(plugin.info.id), `scanPluginInfos finds "${plugin.info.id}" (the enablement decision needs it before loading)`);
}

// --- a job's stop function reaches the caller and actually stops it ---------------------------
{
  // The `lists` shape: a package with one timer whose startBackgroundJobs returns a stop function.
  // Before this, "disabled" only meant "not restarted" — the reconciler sat inside registerTools,
  // so a disabled package kept polling. This asserts the contract rather than the package.
  const scratch = mkdtempSync(join(tmpdir(), 'dibbler-jobs-'));
  const dist = join(scratch, 'timer-plugin', 'dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(dist, 'index.js'),
    [
      "export const info = { id: 'timer-plugin', name: 'Timer', description: 'x' };",
      'export async function registerTools() { return []; }',
      'export async function startBackgroundJobs() {',
      '  globalThis.__ticks = 0;',
      '  const timer = setInterval(() => { globalThis.__ticks += 1; }, 5);',
      '  timer.unref();',
      '  return () => clearInterval(timer);',
      '}',
    ].join('\n'),
  );

  const stops = new Map();
  await loadPlugins(
    scratch,
    {
      llm: null,
      embeddings: null,
      cipher: null,
      db: createPostgresClient({
        async connect() {
          return {
            async query(sql) {
              if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
              return { rows: [] };
            },
            release() {},
          };
        },
      }),
      credentials: { list: async () => [], resolve: async () => undefined, set: async () => {} },
      settings: { get: async () => undefined, set: async () => {} },
      userCredentials: { listUsersWith: async () => [], delete: async () => {} },
      userIntegrationSettings: { list: async () => [], delete: async () => {} },
      userIntegrations: {},
    },
    { registerStop: (id, stop) => stops.set(id, stop) },
  );

  assert(stops.has('timer-plugin'), "a package's stop function reaches the caller via registerStop");
  await new Promise((resolve) => setTimeout(resolve, 30));
  const beforeStop = globalThis.__ticks;
  assert(beforeStop > 0, 'the job actually ran before being stopped');
  stops.get('timer-plugin')();
  const afterStop = globalThis.__ticks;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert(globalThis.__ticks === afterStop, 'calling it halts the timer — no further ticks');

  delete globalThis.__ticks;
  rmSync(scratch, { recursive: true, force: true });
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin disable: all checks passed');
