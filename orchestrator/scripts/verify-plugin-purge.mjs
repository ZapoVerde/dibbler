// Proves the purge sequence: the ordered removals, the refusal on a surviving dependent, and the
// dry run.
//
// The assertion that matters most is the refusal. A cascade into `agent` would destroy
// household-authored views (agent.v_meal_cost joins the plugin's recipes_meals) as a silent side
// effect of an admin cleanup, so purge must refuse and name what blocked it. That is the
// "notify the user" half of the design and it is only real if it is tested.
//
// A fake Postgres answers the specific shapes purge.ts and assetRegistry.ts issue. That is
// deliberately narrow: an unexpected query throws, which is how a new SQL path announces itself.
//
// Run: node orchestrator/scripts/verify-plugin-purge.mjs   (after `npm run build`)

import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPostgresClient } from '../dist/io/postgres.js';
import { purgePlugin, formatPurgeReport } from '../dist/orchestrator/purge.js';
import { registerPluginAssets, declaredAssets } from '../dist/orchestrator/assetRegistry.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/**
 * A stateful fake holding the few tables purge touches. `dependents` is the fixture for the refusal
 * path — the real query returns agent views joining a plugin table.
 */
function createFakeDb(options = {}) {
  const state = {
    assets: [],
    tables: new Map(Object.entries(options.tables ?? {})),
    credentials: new Map(Object.entries(options.credentials ?? {})),
    settings: new Map(Object.entries(options.settings ?? {})),
    userCredentials: new Map(Object.entries(options.userCredentials ?? {})),
    userIntegrationSettings: new Map(Object.entries(options.userIntegrationSettings ?? {})),
    registry: new Set(options.registry ?? []),
    /** `${kind}:${name}` -> Set(pluginId). Seeded by a test to model a shared name. */
    consumers: new Map(
      Object.entries(options.consumers ?? {}).map(([key, ids]) => [key, new Set(ids)]),
    ),
    ledger: new Set(options.ledger ?? []),
    version: new Set(options.version ?? []),
    pluginState: new Set(options.pluginState ?? []),
    deletedSql: [],
    dependents: options.dependents ?? [],
  };

  const consumersOf = (kind, name) => [...(state.consumers.get(`${kind}:${name}`) ?? [])].sort();

  const db = {
    state,
    consumersOf,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          const q = sql.replace(/\s+/g, ' ').trim();
          state.deletedSql.push(q);
          options.onQuery?.(q);

          // --- key consumers ---
          if (q === 'delete from key_consumers where kind = $1 and name = $2 and plugin_id = $3') {
            const set = state.consumers.get(`${params[0]}:${params[1]}`);
            set?.delete(params[2]);
            return { rows: [] };
          }
          if (q.startsWith('select plugin_id from key_consumers') && q.includes('plugin_id <> $3')) {
            return { rows: consumersOf(params[0], params[1]).filter((id) => id !== params[2]).map((plugin_id) => ({ plugin_id })) };
          }
          if (q.startsWith('select plugin_id from key_consumers')) {
            return { rows: consumersOf(params[0], params[1]).map((plugin_id) => ({ plugin_id })) };
          }
          if (q.startsWith('update ') && q.includes('set owner = $2')) {
            // reconcileKeptOwner: display-only bookkeeping, no assertion depends on it here.
            return { rows: [] };
          }

          // --- asset registry ---
          if (q.includes('from plugin_assets a') && q.includes('left join table_ownership o')) {
            // Mirror the LEFT JOIN: table_ownership wins where it knows the table.
            return {
              rows: state.assets
                .filter((a) => a.plugin_id === params[0])
                .map((a) => {
                  const owned = a.kind === 'table'
                    ? (state.ownership ?? []).find((o) => o.table_name === a.identifier)
                    : undefined;
                  return {
                    kind: a.kind,
                    identifier: a.identifier,
                    droppable: owned ? owned.droppable : a.droppable,
                    purge_order: owned ? owned.purge_order : a.purge_order,
                  };
                }),
            };
          }
          if (q.startsWith('delete from plugin_assets')) {
            const keep = new Set(params[1] ?? []);
            state.assets = state.assets.filter(
              (a) => a.plugin_id !== params[0] || keep.has(`${a.kind}:${a.identifier}`),
            );
            return { rows: [] };
          }
          if (q.startsWith('insert into plugin_assets')) {
            const pairs = [];
            for (let i = 1; i < params.length; i += 2) pairs.push([params[i], params[i + 1]]);
            for (const [kind, identifier] of pairs) {
              const exists = state.assets.some(
                (a) => a.plugin_id === params[0] && a.kind === kind && a.identifier === identifier,
              );
              if (!exists) {
                state.assets.push({ plugin_id: params[0], kind, identifier, droppable: true, purge_order: 0 });
              }
            }
            return { rows: [] };
          }

          // --- dependents ---
          if (q.includes('from pg_class t')) return { rows: state.dependents };

          // --- row counts ---
          if (q.startsWith('select to_regclass($1) is not null as present')) {
            const name = String(params[0]).replace(/^public\./, '');
            const rows = state.tables.get(name);
            if (!rows) return { rows: [{ present: false, total: '0' }] };
            return { rows: [{ present: true, total: String(rows.length) }] };
          }

          // --- deletes ---
          let m = q.match(/^delete from "([a-z0-9_]+)"$/);
          if (m) {
            const table = state.tables.get(m[1]);
            const count = table ? table.length : 0;
            if (table) table.length = 0;
            return { rows: [], rowCount: count };
          }
          if (q === 'delete from provider_credentials where name = $1') {
            state.credentials.delete(params[0]);
            return { rows: [] };
          }
          if (q === 'delete from orchestrator_settings where key = $1') {
            state.settings.delete(params[0]);
            return { rows: [] };
          }
          if (q === 'delete from user_credentials where name = $1 returning user_id') {
            const had = state.userCredentials.delete(params[0]);
            return { rows: had ? [{ user_id: 'u1' }] : [] };
          }
          if (q === 'delete from user_integration_settings where key = $1 returning user_id') {
            const had = state.userIntegrationSettings.delete(params[0]);
            return { rows: had ? [{ user_id: 'u1' }] : [] };
          }
          const registry = q.match(/^delete from "(setting_keys|credential_names|user_credential_names|user_integration_setting_keys)" where "(key|name)" = any/);
          if (registry) {
            const names = params[0] ?? [];
            const hit = names.filter((n) => state.registry.has(n));
            for (const n of hit) state.registry.delete(n);
            return { rows: hit.map((n) => ({ [registry[2]]: n })) };
          }
          if (q.startsWith('drop table if exists')) {
            m = q.match(/^drop table if exists "([a-z0-9_]+)"$/);
            state.tables.delete(m[1]);
            return { rows: [] };
          }
          if (q === 'delete from applied_migrations where plugin_id = $1 returning filename') {
            const hit = [...state.ledger].filter((f) => f.startsWith(`${params[0]}|`));
            for (const f of hit) state.ledger.delete(f);
            return { rows: hit.map((f) => ({ filename: f.split('|')[1] })) };
          }
          if (q === 'delete from plugin_data_version where plugin_id = $1 returning plugin_id') {
            const had = state.version.delete(params[0]);
            return { rows: had ? [{ plugin_id: params[0] }] : [] };
          }
          if (q === 'delete from plugin_state where plugin_id = $1') {
            state.pluginState.delete(params[0]);
            return { rows: [] };
          }

          throw new Error(`fake db got an unexpected query: ${q}`);
        },
        release() {},
      };
    },
  };
  return { db: createPostgresClient(db), state };
}

const PLUGIN = 'demo';

async function seedAssets(db) {
  await registerPluginAssets(db, PLUGIN, {
    tables: ['demo_parent', 'demo_child'],
    settings: ['demo_setting', 'demo_unused_setting'],
    credentials: ['demo_credential'],
    userCredentials: ['demo_user_credential'],
    userIntegrationSettings: ['demo_user_setting'],
    files: [{ env: 'DEMO_DATA_DIR', subdir: 'downloads' }],
  });
}

/** The consumer rows a real boot would have written for the seeded declaration. Without them every
 *  value is "used by nobody", which is a different test than the one here. */
const SEEDED_CONSUMERS = {
  'setting:demo_setting': ['demo'],
  'setting:demo_unused_setting': ['demo'],
  'credential:demo_credential': ['demo'],
  'user_credential:demo_user_credential': ['demo'],
  'user_integration_setting:demo_user_setting': ['demo'],
};

// --- 1. the declared manifest is recorded, reconciled, and readable --------------------------
{
  const { db, state } = createFakeDb();
  const count = await registerPluginAssets(db, PLUGIN, {
    tables: ['a', 'b'],
    settings: ['s1'],
    credentials: ['c1'],
    files: [{ env: 'DEMO_DIR', subdir: 'x' }],
  });
  assert(count === 5, `every declared asset is registered (got ${count})`);
  assert(state.assets.filter((a) => a.kind === 'file')[0].identifier === 'DEMO_DIR/x', 'a file asset records as ENV/subdir, so one column holds the whole locator');

  // Re-declaring with fewer assets must DROP the claims it no longer makes, or a purge would later
  // try to delete things the package has stopped owning.
  await registerPluginAssets(db, PLUGIN, { tables: ['a'] });
  const remaining = state.assets.map((a) => `${a.kind}:${a.identifier}`);
  assert(remaining.length === 1 && remaining[0] === 'table:a', 're-declaring reconciles: a removed asset stops being claimed');

  // An invalid identifier is skipped rather than reaching DDL.
  await registerPluginAssets(db, PLUGIN, { tables: ['ok_table', 'bad table; drop'] });
  const afterUnsafe = state.assets.map((a) => a.identifier);
  assert(afterUnsafe.length === 1 && afterUnsafe[0] === 'ok_table', 'an unsafe identifier is skipped, so it cannot reach a DDL statement; the valid sibling still registers');

  const read = await declaredAssets(db, PLUGIN);
  assert(read.length === 1 && read[0].identifier === 'ok_table', 'declaredAssets returns what was registered');
}

// --- 2. the ordered purge ------------------------------------------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), 'dibbler-purge-'));
  const downloads = join(dir, 'downloads');
  mkdirSync(downloads, { recursive: true });
  writeFileSync(join(downloads, 'book.txt'), 'x');
  process.env.DEMO_DATA_DIR = dir;

  const { db, state } = createFakeDb({
    tables: { demo_parent: [1, 2], demo_child: [1, 2, 3] },
    credentials: { demo_credential: 'secret' },
    settings: { demo_setting: 'v', demo_unused_setting: 'v' },
    userCredentials: { demo_user_credential: 'v' },
    userIntegrationSettings: { demo_user_setting: 'v' },
    registry: ['demo_setting', 'demo_unused_setting', 'demo_credential', 'demo_user_credential', 'demo_user_setting'],
    consumers: SEEDED_CONSUMERS,
    ledger: ['demo|0001_demo.sql'],
    version: ['demo'],
    pluginState: ['demo'],
  });
  await seedAssets(db);

  const report = await purgePlugin({ db, pluginId: PLUGIN });

  assert(report.refused === false, 'with no dependents the purge proceeds');
  assert(report.tablesDropped.includes('demo_parent') && report.tablesDropped.includes('demo_child'), 'both declared tables are dropped');
  assert(report.rowsDeleted.demo_parent === 2 && report.rowsDeleted.demo_child === 3, 'the row counts are reported before deletion');
  assert(!state.tables.has('demo_parent'), 'the tables are actually gone from the database');
  assert(report.credentialsDeleted.includes('demo_credential'), 'the credential is removed');
  assert(report.settingsDeleted.length === 2, 'both declared settings are removed');
  assert(report.userValuesDeleted === 2, 'per-member values across both tables are counted');
  assert(report.registryDeleted === 5, `registry rows are removed after the values (got ${report.registryDeleted})`);
  assert(state.registry.size === 0, 'and the registry is actually empty');
  assert(report.ledgerForgotten === 1, 'the migration ledger is forgotten, so a reinstall re-runs');
  assert(report.versionForgotten === true, 'the recorded data version is forgotten too — otherwise an older build stays refused');
  assert(!state.pluginState.has('demo'), 'the enablement row is cleared, so the package default applies again');
  assert(report.filesDeleted.length === 1 && !existsSync(downloads), 'the declared file directory is removed');
  assert(report.notes.length === 0 || report.notes.every((n) => !n.includes('REFUSED')), 'no refusal note on a clean purge');

  delete process.env.DEMO_DATA_DIR;
  rmSync(dir, { recursive: true, force: true });
}

// --- 3. a surviving dependent refuses the whole purge --------------------------------------
{
  const { db, state } = createFakeDb({
    tables: { demo_parent: [1], demo_child: [1] },
    credentials: { demo_credential: 'secret' },
    dependents: [
      { dependent: 'agent.v_demo_total', dependent_kind: 'v', table_name: 'demo_parent' },
      { dependent: 'other_table', dependent_kind: 'constraint', table_name: 'demo_child' },
    ],
  });
  await seedAssets(db);

  const report = await purgePlugin({ db, pluginId: PLUGIN });

  assert(report.refused === true, 'a surviving dependent refuses the purge');
  assert(report.blockers.length === 2, 'every blocked table is named');
  const parentBlocker = report.blockers.find((b) => b.identifier === 'demo_parent');
  assert(parentBlocker.dependents.includes('agent.v_demo_total'), 'the agent view is named, so the person can drop it themselves');
  const childBlocker = report.blockers.find((b) => b.identifier === 'demo_child');
  assert(childBlocker.dependents.some((d) => d.includes('foreign key')), 'an FK dependent is labelled as such');

  // The important half: refusing must change NOTHING. A partial cleanup here would be worse than
  // the cascade it replaces, because it would leave the package half-purged.
  assert(state.tables.get('demo_parent').length === 1, 'the refusing purge deleted no rows');
  assert(state.credentials.has('demo_credential'), 'and removed no credential');
  assert(report.tablesDropped.length === 0 && report.registryDeleted === 0, 'and dropped nothing and cleaned no registry');
  assert(report.notes.some((n) => n.includes('refused')), 'the report says why it refused');
}

// --- 3b. an acknowledged dependency empties instead of refusing ------------------------------
{
  // The live shape: irc_downloads is referenced by CORE book_reading_progress, which will always be
  // there, so the package declares droppable: false. The purge empties the table (letting the FK's
  // on-delete-set-null clean the referencing rows) instead of refusing forever.
  const { db, state } = createFakeDb({
    tables: { demo_parent: [1, 2] },
    dependents: [
      { dependent: 'book_reading_progress', dependent_kind: 'constraint', table_name: 'demo_parent' },
    ],
  });
  await registerPluginAssets(db, PLUGIN, { tables: ['demo_parent'] });
  // Declared as non-droppable, the way the FK-adding migration would.
  state.assets[0].droppable = false;

  const report = await purgePlugin({ db, pluginId: PLUGIN });
  assert(report.refused === false, 'an acknowledged (droppable:false) dependency does not refuse the purge');
  assert(report.tablesEmptied.includes('demo_parent'), 'the table is emptied rather than dropped');
  assert(!report.tablesDropped.includes('demo_parent'), 'and not dropped, because the FK would fail');
  assert(state.tables.get('demo_parent').length === 0, 'its rows are gone');
  assert(report.notes.some((n) => n.includes('emptied rather than dropped')), 'the report says why it was emptied');
  assert(report.notes.some((n) => n.includes('book_reading_progress')), 'and names the dependent');
}

// --- 3c. a table owned by the SAME package is ordering, not a blocker -------------------------
{
  const { db } = createFakeDb({
    tables: { demo_parent: [1], demo_child: [1] },
    dependents: [
      { dependent: 'demo_child', dependent_kind: 'constraint', table_name: 'demo_parent' },
    ],
  });
  await registerPluginAssets(db, PLUGIN, { tables: ['demo_parent', 'demo_child'] });

  const report = await purgePlugin({ db, pluginId: PLUGIN });
  assert(report.refused === false, 'an FK from a table in the same package is handled by purge_order, not by refusing');
  assert(report.tablesDropped.length === 2, 'both tables are dropped');
}

// --- 3d. a view in ANY schema counts as a dependent, not just agent's -----------------------
{
  // Regression: the dependency query used to filter out views in the table's own schema, so a
  // household's public view over a plugin table was missed. The purge then deleted the rows and
  // FAILED at DROP with "other objects depend on it" — a partial purge, the one outcome worse than
  // refusing. Asserted here by checking the emitted SQL rather than a real database.
  const seen = [];
  const { db } = createFakeDb({ onQuery: (q) => seen.push(q) });

  await registerPluginAssets(db, PLUGIN, { tables: ['demo_parent'] });
  await purgePlugin({ db, pluginId: PLUGIN });

  const dependencyQuery = seen.find((q) => q.includes('from pg_class t'));
  assert(dependencyQuery !== undefined, 'the purge asks what depends on its tables');
  assert(!dependencyQuery.includes('dc.relnamespace'), 'the dependency check does not filter views by schema — a public view blocks a purge too');
}

// --- 3e. table_ownership overrides the package's own claim ------------------------------------
{
  // A package can rewrite its manifest; it cannot argue with a foreign key. Where both know a table,
  // the schema's answer wins — otherwise a package could declare droppable:true and a purge would
  // fail at DROP with a half-cleaned database.
  const { db, state } = createFakeDb({
    tables: { demo_parent: [1] },
    dependents: [
      { dependent: 'book_reading_progress', dependent_kind: 'constraint', table_name: 'demo_parent' },
    ],
  });
  state.ownership = [{ table_name: 'demo_parent', droppable: false, purge_order: 5 }];

  await registerPluginAssets(db, PLUGIN, { tables: ['demo_parent'] });
  // The manifest says droppable:true (the default), the schema says false.
  assert(state.assets[0].droppable === true, 'the fixture starts with the package claiming it is droppable');

  const report = await purgePlugin({ db, pluginId: PLUGIN });
  assert(report.tablesEmptied.includes('demo_parent'), 'table_ownership wins: the table is emptied, not dropped');
  assert(report.refused === false, 'and an acknowledged dependency does not refuse the purge');
}

// --- 4. dry run reports without changing anything -------------------------------------------
{
  const { db, state } = createFakeDb({
    tables: { demo_parent: [1, 2], demo_child: [1] },
    credentials: { demo_credential: 'secret' },
  });
  await seedAssets(db);

  const report = await purgePlugin({ db, pluginId: PLUGIN, dryRun: true });

  assert(report.dryRun === true, 'the report marks itself a dry run');
  assert(report.tablesDropped.length === 2, 'it reports the tables it would drop');
  assert(state.tables.get('demo_parent').length === 2, 'but deletes no rows');
  assert(state.credentials.has('demo_credential'), 'and removes no credential');
  assert(
    report.credentialsDeleted.includes('demo_credential'),
    'while still reporting the credential it would remove — a dry run states the plan, the same way tablesDropped does',
  );
  assert(report.valuesKept.length === 0, 'and nothing is reported as kept while every name has no other consumer');
}

// --- 4b. a value another package consumes is KEPT, and the keep is reported ------------------
{
  // The rule: a row per (kind, name, package); a value is deleted only when the last consumer goes.
  // `ntfy_topic` is the live shape — notifications declares it, temporal and seqta read it.
  const { db, state } = createFakeDb({
    credentials: { demo_credential: 'secret' },
    settings: { demo_setting: 'v', demo_unused_setting: 'v' },
    userCredentials: { demo_user_credential: 'v' },
    userIntegrationSettings: { demo_user_setting: 'v' },
    registry: ['demo_setting', 'demo_unused_setting', 'demo_credential', 'demo_user_credential', 'demo_user_setting'],
    consumers: {
      ...SEEDED_CONSUMERS,
      'credential:demo_credential': ['demo', 'reader'],
    },
  });
  await registerPluginAssets(db, PLUGIN, {
    settings: ['demo_setting', 'demo_unused_setting'],
    credentials: ['demo_credential'],
    userCredentials: ['demo_user_credential'],
    userIntegrationSettings: ['demo_user_setting'],
  });

  const report = await purgePlugin({ db, pluginId: PLUGIN });

  assert(
    !report.credentialsDeleted.includes('demo_credential'),
    'a credential another package still consumes is not deleted',
  );
  assert(state.credentials.has('demo_credential'), 'and the value is still in the store');
  assert(
    report.valuesKept.some((k) => k.kind === 'credential' && k.name === 'demo_credential' && k.usedBy.includes('reader')),
    'the keep is reported with the surviving consumer named, rather than skipped silently',
  );
  assert(
    state.registry.has('demo_credential'),
    'the registry row survives too — deleting it would break the surviving consumer with an FK violation',
  );
  assert(report.settingsDeleted.length === 2, 'meanwhile an unshared setting still goes');
  assert(
    (state.consumers.get('credential:demo_credential') ?? new Set()).has('reader'),
    'and only the purging package lost its consumer row',
  );
}

// --- 4c. the last consumer going is what finally deletes the value ---------------------------
{
  // The sequence an operator actually runs: purge the declarer, the reader keeps the value; purge
  // the reader later, and only then does the value go.
  const consumers = {
    'credential:demo_credential': ['demo', 'reader'],
  };
  const first = createFakeDb({
    credentials: { demo_credential: 'secret' },
    registry: ['demo_credential'],
    consumers,
  });
  await registerPluginAssets(first.db, PLUGIN, { credentials: ['demo_credential'] });
  const firstReport = await purgePlugin({ db: first.db, pluginId: PLUGIN });

  // Now the reader is purged and it was the only remaining consumer.
  const second = createFakeDb({
    credentials: { demo_credential: 'secret' },
    registry: ['demo_credential'],
    consumers: { 'credential:demo_credential': ['reader'] },
  });
  await registerPluginAssets(second.db, 'reader', { credentials: ['demo_credential'] });
  const secondReport = await purgePlugin({ db: second.db, pluginId: 'reader' });

  assert(
    firstReport.valuesKept.some((k) => k.name === 'demo_credential') &&
      first.state.credentials.has('demo_credential'),
    'purging the declaring package leaves the value in place for the reader',
  );
  assert(
    secondReport.credentialsDeleted.includes('demo_credential'),
    'purging the last consumer deletes it',
  );
  assert(!second.state.credentials.has('demo_credential'), 'and the store is clean afterwards');
}

// --- 4d. a dry run reports a keep without releasing the consumer row -------------------------
{
  const { db, state } = createFakeDb({
    credentials: { demo_credential: 'secret' },
    registry: ['demo_credential'],
    consumers: { 'credential:demo_credential': ['demo', 'reader'] },
  });
  await registerPluginAssets(db, PLUGIN, { credentials: ['demo_credential'] });

  const report = await purgePlugin({ db, pluginId: PLUGIN, dryRun: true });

  assert(
    report.valuesKept.some((k) => k.name === 'demo_credential' && k.usedBy.includes('reader')),
    'a dry run says the credential would be kept',
  );
  assert(
    (state.consumers.get('credential:demo_credential') ?? new Set()).has('demo'),
    'and it did not release this package row — a dry run changes nothing, including bookkeeping',
  );
  assert(state.credentials.has('demo_credential'), 'and the value is untouched');
}


{
  const { db } = createFakeDb();
  const report = await purgePlugin({ db, pluginId: 'never-loaded' });
  assert(report.notes.length > 0 && report.notes[0].includes('no purge assets'), 'a package with no declaration reports that, rather than appearing to succeed');
  assert(report.tablesDropped.length === 0 && report.registryDeleted === 0, 'and does nothing');
}

// --- 6. the rendered report says the useful things ------------------------------------------
{
  const { db } = createFakeDb({ dependents: [{ dependent: 'agent.v_x', dependent_kind: 'v', table_name: 'demo_parent' }] });
  await seedAssets(db);
  const text = formatPurgeReport(await purgePlugin({ db, pluginId: PLUGIN }));
  assert(text.includes('REFUSED'), 'the rendered refusal is visible at a glance');
  assert(text.includes('agent.v_x'), 'and names the dependent to remove');
}

console.log(process.exitCode === 1 ? '\nsome checks failed' : '\nplugin purge: all checks passed');
