// Proves orchestrator/src/bootstrap/pluginState.ts — the resolver that decides which packages the
// loader skips, and the boot seed that keeps an existing deployment's behaviour across the deploy
// that introduces the switch.
//
// Two things matter here and neither is about SQL:
//
//   1. The resolution rule. A package with no checkbox is never disabled. An explicit
//      `plugin_state` row wins; with no row, the package's own `enabledByDefault` decides; and
//      absent that, the package is OFF. Getting any clause backwards is the bug that silently
//      disables everything on a fresh install.
//   2. The seed discriminator. A .sql seed would run on a brand-new volume too, handing every
//      install all the add-ons. The seed is therefore at boot and conditional on the database
//      already holding a household.
//
// Run: node orchestrator/scripts/verify-plugin-state.mjs   (after `npm run build`)

import { createPostgresClient } from '../dist/io/postgres.js';
import {
  createPluginStateStore,
  databaseHasHousehold,
  decideEnablement,
  resolveDisabled,
  seedEstablishedDatabase,
} from '../dist/bootstrap/pluginState.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- the resolution rule, as a pure function -------------------------------------------------
{
  const packages = [
    { id: 'core-pkg' },                                  // no checkbox          -> NEVER disabled
    { id: 'opt-in', checkbox: true, enabledByDefault: true },   // checkbox, default on  -> ON
    { id: 'opt-out', checkbox: true, enabledByDefault: false }, // checkbox, default off -> OFF
    { id: 'bare', checkbox: true },                      // checkbox, no default -> OFF
    { id: 'explicitly-on', checkbox: true },             // row says on          -> ON
    { id: 'explicitly-off', checkbox: true, enabledByDefault: true }, // row says off  -> OFF
  ];
  const rows = [
    { pluginId: 'explicitly-on', enabled: true },
    { pluginId: 'explicitly-off', enabled: false },
    { pluginId: 'core-pkg', enabled: false },            // a stray row cannot switch off core
    { pluginId: 'since-uninstalled', enabled: true },
  ];

  const { ids, unknown } = resolveDisabled({ rows, packages });

  assert(!ids.has('core-pkg'), 'a package with no checkbox is never disabled, even with a stray disabled row — core by intent always loads');
  assert(!ids.has('opt-in'), 'a package that declares enabledByDefault: true loads with no row');
  assert(ids.has('opt-out'), 'a package that declares enabledByDefault: false does not load');
  assert(ids.has('bare'), 'an opted-in package with no default is off — opt-in is the default for add-ons');
  assert(!ids.has('explicitly-on'), 'an explicit enabled row loads a package with no default');
  assert(ids.has('explicitly-off'), 'an explicit disabled row beats a true default');
  assert(unknown.includes('since-uninstalled'), 'a row for a package that is gone is reported, not crashed on');
  assert(!unknown.includes('opt-in'), 'installed ids are not reported as unknown');
  assert(ids.size === 3, 'exactly the three unenabled switchable packages are in the disabled set');
}

// --- an empty package list resolves to nothing disabled --------------------------------------
{
  const { ids, unknown } = resolveDisabled({ rows: [{ pluginId: 'x', enabled: false }], packages: [] });
  assert(ids.size === 0, 'no installed packages means nothing to disable');
  assert(unknown.length === 1, 'the stray row is still reported');
}

// --- an in-memory stand-in for plugin_state --------------------------------------------------
function createFakePool() {
  const rows = new Map();
  const statements = [];
  return {
    rows,
    statements,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          statements.push({ sql, params });

          if (sql.includes('select plugin_id, enabled from plugin_state')) {
            return { rows: [...rows].map(([plugin_id, enabled]) => ({ plugin_id, enabled })) };
          }
          if (sql.includes('insert into plugin_state')) {
            // The seed path: (id, true) pairs, on conflict do nothing.
            const pairs = [];
            for (let i = 0; i < params.length; i += 1) pairs.push(params[i]);
            for (const id of pairs) if (!rows.has(id)) rows.set(id, true);
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// --- the seed is insert-only: a deliberate "off" survives a restart ---------------------------
{
  const pool = createFakePool();
  pool.rows.set('deliberately-off', false);
  const store = createPluginStateStore(createPostgresClient(pool));

  const written = await store.seed(['deliberately-off', 'never-decided']);
  assert(written === 2, 'seed reports the ids it attempted');
  assert(pool.rows.get('deliberately-off') === false, 'seed does not overwrite an existing decision');
  assert(pool.rows.get('never-decided') === true, 'seed enables an id with no row');
}

// --- the discriminator: fresh volume seeds nothing -------------------------------------------
{
  const seeded = await seedEstablishedDatabase(
    { seed: async () => { throw new Error('must not be called'); }, enabledRows: async () => [], set: async () => {} },
    ['books', 'email'],
    { hasHousehold: false, hasRows: false },
  );
  assert(seeded === 0, 'a fresh volume seeds nothing — an install starts default-off');
}

// --- an established database with an empty table seeds every installed package ----------------
{
  const calls = [];
  const seeded = await seedEstablishedDatabase(
    {
      seed: async (ids) => { calls.push(ids); return ids.length; },
      enabledRows: async () => [],
      set: async () => {},
    },
    ['books', 'email'],
    { hasHousehold: true, hasRows: false },
  );
  assert(seeded === 2, 'an established database with no rows is seeded');
  assert(calls.length === 1 && calls[0].join(',') === 'books,email', 'the seed is one call carrying every installed id');
}

// --- once seeded, a restart never re-seeds ---------------------------------------------------
{
  let seeded = false;
  const count = await seedEstablishedDatabase(
    { seed: async (ids) => { seeded = true; return ids.length; }, enabledRows: async () => [{ pluginId: 'x', enabled: true }], set: async () => {} },
    ['books'],
    { hasHousehold: true, hasRows: true },
  );
  assert(count === 0 && seeded === false, 'a non-empty table is never re-seeded — the household keeps its choices');
}

// --- household detection excludes the non-human system row -----------------------------------
{
  const pool = {
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          assert(sql.includes("user_id <> '00000000-0000-0000-0000-000000000000'"), 'the household check excludes the system row');
          return { rows: [{ present: params.length === 0 ? true : true }] };
        },
        release() {},
      };
    },
  };
  const has = await databaseHasHousehold(createPostgresClient(pool));
  assert(has === true, 'databaseHasHousehold reports what the query says');
}


// --- seed-then-resolve: the boot that introduces the switch keeps everything on ----------------
{
  // The regression this guards: resolving before seeding gives the first boot after the deploy a
  // registry with every add-on missing, and then writes the correct rows — so the only symptom is
  // one boot where half the app is gone. decideEnablement exists so the order is testable.
  const rows = new Map();
  const store = {
    async enabledRows() { return [...rows].map(([pluginId, enabled]) => ({ pluginId, enabled })); },
    async set(id, enabled) { rows.set(id, enabled); },
    async seed(ids) { for (const id of ids) if (!rows.has(id)) rows.set(id, true); return ids.length; },
  };
  const decision = await decideEnablement({
    store,
    defaults: [
      { id: 'calendar', checkbox: false },
      { id: 'github', checkbox: true },
      { id: 'web', checkbox: true },
    ],
    hasHousehold: true,
  });
  assert(decision.seeded === 3, 'an established database with an empty table seeds on the boot that introduces the switch');
  assert(decision.disabled.size === 0, 'and resolves to nothing disabled — the registry is built with every add-on present');
  assert(rows.get('github') === true, 'the seeded row is what the resolver then reads');
}

// --- a fresh volume decides default-off without seeding --------------------------------------
{
  const rows = new Map();
  const store = {
    async enabledRows() { return [...rows].map(([pluginId, enabled]) => ({ pluginId, enabled })); },
    async set(id, enabled) { rows.set(id, enabled); },
    async seed(ids) { for (const id of ids) if (!rows.has(id)) rows.set(id, true); return ids.length; },
  };
  const decision = await decideEnablement({
    store,
    defaults: [{ id: 'calendar', checkbox: false }, { id: 'github', checkbox: true }],
    hasHousehold: false,
  });
  assert(decision.seeded === 0, 'a fresh volume seeds nothing');
  assert(decision.disabled.has('github'), 'a fresh volume has the add-on off');
  assert(!decision.disabled.has('calendar'), 'and core packages still load');
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin state: all checks passed');
