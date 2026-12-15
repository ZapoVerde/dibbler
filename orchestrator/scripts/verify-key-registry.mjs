// Proves orchestrator/src/orchestrator/keyRegistry.ts — the module that lets a plugin own its
// setting/credential names instead of a core migration restating the whole CHECK vocabulary
// (db/migrations/0113_key_registry.sql), and records who consumes each name so a purge cannot delete
// a value another installed package still uses (db/migrations/0125_key_consumers.sql).
//
// Against a fake pool, no real Postgres, the same style as verify-provider-credentials.mjs. What
// matters here is the shape of the writes, because the FK is what enforces correctness in the real
// database: one INSERT per registry, values as bound parameters, and an invalid name skipped with a
// warning rather than sent to the database.
//
// The consumer half is proved by behaviour rather than by SQL text: register a declaration, then ask
// the fake who consumes a name. That is the same question purge.ts asks.
//
// Run: node orchestrator/scripts/verify-key-registry.mjs   (after `npm run build`)

import { createPostgresClient } from '../dist/io/postgres.js';
import {
  consumersOf,
  reconcileRegistryOwners,
  registerCoreKeyConsumers,
  registerPluginKeys,
} from '../dist/orchestrator/keyRegistry.js';
import { loadPlugins } from '../dist/orchestrator/pluginLoader.js';
import { isInstalled, skip } from './plugin-roots.mjs';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/**
 * An in-memory stand-in for the four registry tables plus key_consumers. Records each statement so
 * the test can assert on parameters, and honours both conflict clauses the way Postgres would:
 * `do nothing` on the consumer insert and on the registry insert, plus the owner-reconciliation
 * UPDATE that runs after every package has loaded.
 */
function createFakePool() {
  const tables = {
    setting_keys: new Map(),
    credential_names: new Map(),
    user_credential_names: new Map(),
    user_integration_setting_keys: new Map(),
  };
  /** `${kind}:${name}` -> Map(pluginId -> true) */
  const consumers = new Map();
  const statements = [];

  const consumerSet = (key) => {
    if (!consumers.has(key)) consumers.set(key, new Map());
    return consumers.get(key);
  };
  const consumerIds = (key) => [...(consumers.get(key)?.keys() ?? [])].sort();

  const REGISTRY_KIND = {
    setting_keys: 'setting',
    credential_names: 'credential',
    user_credential_names: 'user_credential',
    user_integration_setting_keys: 'user_integration_setting',
  };

  return {
    tables,
    consumers,
    consumerIds,
    statements,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          const q = sql.replace(/\s+/g, ' ').trim();

          // --- consumer reconciliation ---
          if (q.startsWith('delete from key_consumers where plugin_id = $1')) {
            const keep = new Set(params[1] ?? []);
            for (const [key, set] of consumers) {
              if (!keep.has(key)) set.delete(params[0]);
            }
            return { rows: [] };
          }
          if (q.startsWith('insert into key_consumers (kind, name, plugin_id)')) {
            statements.push({ table: 'key_consumers', sql: q, params });

            // Placeholder numbering must be exactly $1..$n with no gaps and no reuse. A stride bug
            // here is invisible to a fake that just reads `params` positionally — it showed up in
            // production as "could not determine data type of parameter $4" for a two-entry insert,
            // because the old stride assumed (kind, name, plugin) tuples instead of (kind, name)
            // pairs plus a shared $1. Asserted on the SQL text, which is the only place it is visible.
            const numbers = [...q.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
            const distinct = [...new Set(numbers)].sort((a, b) => a - b);
            const contiguous = distinct.every((value, index) => value === index + 1);
            assert(
              numbers.length > 0 && contiguous && distinct[distinct.length - 1] === params.length,
              `the consumer insert numbers its placeholders $1..$${params.length} with no gap (got ${
                distinct.join(',') || 'none'
              } for ${params.length} parameters)`,
            );

            // Two shapes: the per-package batch ($1 = plugin id, then kind/name pairs) and core's
            // batch (kind/name pairs with 'core' literal). Detect by the literal.
            if (q.includes("'core'")) {
              for (let i = 0; i < params.length; i += 2) {
                consumerSet(`${params[i]}:${params[i + 1]}`).set('core', true);
              }
            } else {
              for (let i = 1; i < params.length; i += 2) {
                consumerSet(`${params[i]}:${params[i + 1]}`).set(params[0], true);
              }
            }
            return { rows: [] };
          }
          if (q.startsWith('select plugin_id from key_consumers')) {
            return { rows: consumerIds(`${params[0]}:${params[1]}`).map((plugin_id) => ({ plugin_id })) };
          }

          // --- owner reconciliation ---
          if (q.startsWith('update ') && q.includes('from ( select c.name')) {
            const table = q.match(/update (\w+) r/)[1];
            const column = q.match(/where r\.(\w+) = s\.name/)[1];
            const kind = params[0];
            const corrected = [];
            for (const [name, owner] of tables[table]) {
              const ids = consumerIds(`${kind}:${name}`).filter((id) => id !== 'core');
              if (ids.length === 0) continue;
              const target = ids[0];
              if (target === owner) continue;
              if (ids.includes(owner)) continue;
              tables[table].set(name, target);
              corrected.push({ [column]: name });
            }
            assert(
              kind === REGISTRY_KIND[table],
              `the owner reconciliation for ${table} is told the matching consumer kind "${kind}"`,
            );
            return { rows: corrected };
          }

          // --- registry rows ---
          const match = q.match(/insert into (\w+) \((\w+), owner\)/);
          if (!match) throw new Error(`fake pool got an unexpected query: ${q}`);
          const [, table, column] = match;
          statements.push({ table, sql: q, params });

          for (let i = 0; i < params.length; i += 2) {
            const name = params[i];
            const owner = params[i + 1];
            // `on conflict (col) do nothing`: the first claimant keeps the slot. `owner` is then
            // corrected by the reconciliation pass, which is what the test exercises separately.
            if (!tables[table].has(name)) tables[table].set(name, owner);
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
}

const pool = createFakePool();
const db = createPostgresClient(pool);

// --- one INSERT per registry, not per name ---
{
  const registered = await registerPluginKeys(db, 'demo', {
    settingKeys: ['demo_a', 'demo_b'],
    credentialNames: ['demo_key'],
  });
  assert(registered === 3, 'registerPluginKeys reports how many names it attempted');
  assert(
    pool.statements.filter((s) => s.table !== 'key_consumers').length === 2,
    'two registries declared means two registry statements, not three rows over three statements',
  );
  assert(pool.tables.setting_keys.get('demo_a') === 'demo', 'a setting key is recorded against the declaring plugin id');
  assert(pool.tables.setting_keys.get('demo_b') === 'demo', 'every declared setting key is inserted, not just the first');
  assert(pool.tables.credential_names.get('demo_key') === 'demo', 'a credential name is recorded against the plugin id');
  assert(pool.tables.user_credential_names.size === 0, 'a registry the plugin did not declare is left alone');
}

// --- values are bound parameters, never interpolated ---
{
  const insert = pool.statements.find((s) => s.table === 'setting_keys');
  assert(insert.sql.includes('($1, $2), ($3, $4)'), 'placeholders are numbered across the whole batch');
  assert(insert.params.join(',') === 'demo_a,demo,demo_b,demo', 'names and owner travel as parameters, in name,owner pairs');
  assert(!insert.sql.includes('demo_a'), 'no name is interpolated into the SQL text');
}

// --- every declared name gets a consumer row, including a core-owned one it only reads ---
{
  const settingsConsumers = await consumersOf(db, 'setting', 'demo_a');
  assert(settingsConsumers.includes('demo'), 'a declared name records the declaring package as a consumer');

  const keyConsumers = await consumersOf(db, 'credential', 'demo_key');
  assert(keyConsumers.includes('demo'), 'the same happens for a credential name');
}

// --- a second consumer is recorded alongside the first, not instead of it ---
{
  await registerPluginKeys(db, 'demo-reader', {
    consumes: [{ kind: 'setting', name: 'demo_a' }],
  });
  const ids = await consumersOf(db, 'setting', 'demo_a');
  assert(ids.includes('demo') && ids.includes('demo-reader'), 'a name shared by two packages has both rows');
  assert(pool.tables.setting_keys.get('demo_a') === 'demo', 'the original owner keeps the registry slot while it still consumes');
}

// --- the owner is corrected once the incumbent stops consuming ---
{
  // `notion_token` said `lists` for months because the conflict branch never touched `owner`. Here the
  // original declarer drops the name entirely and a later declarer takes the slot.
  await registerPluginKeys(db, 'demo', { settingKeys: ['demo_b'], credentialNames: ['demo_key'] });
  assert(
    !(await consumersOf(db, 'setting', 'demo_a')).includes('demo'),
    'a package that stops declaring a name stops being a consumer of it',
  );
  assert(
    pool.tables.setting_keys.get('demo_a') === 'demo',
    'the owner is still the original claimant until the reconciliation pass runs — the insert never rewrites it',
  );

  await reconcileRegistryOwners(db);
  assert(
    pool.tables.setting_keys.get('demo_a') === 'demo-reader',
    'the reconciliation pass points the owner at the package that still consumes the name',
  );
}

// --- reconciliation: a dropped declaration stops counting ---
{
  await registerPluginKeys(db, 'demo', { settingKeys: [] });
  const ids = await consumersOf(db, 'setting', 'demo_a');
  assert(!ids.includes('demo'), 'a package that stops declaring a name loses its consumer row');
  assert(ids.includes('demo-reader'), 'while a package that still declares it keeps its own');
}

// --- an invalid name is skipped, the valid ones still land ---
{
  const pool2 = createFakePool();
  const db2 = createPostgresClient(pool2);
  const registered = await registerPluginKeys(db2, 'demo', {
    settingKeys: ['good_name', 'Bad-Name', 'also bad'],
  });
  assert(registered === 1, 'only the one valid name is registered');
  assert(pool2.tables.setting_keys.has('good_name'), 'the valid name is inserted');
  assert(!pool2.tables.setting_keys.has('Bad-Name'), 'a name with an uppercase letter or hyphen is skipped');
  assert(pool2.statements[0].params.length === 3, 'the statement carries only the valid name, plus the consumer kind');
}

// --- a failing registry logs and does not throw ---
{
  const failingPool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          throw new Error('relation "setting_keys" does not exist');
        },
        release() {},
      };
    },
  };
  const db3 = createPostgresClient(failingPool);
  let threw = false;
  try {
    await registerPluginKeys(db3, 'demo', { settingKeys: ['a'] });
  } catch {
    threw = true;
  }
  assert(threw === false, 'a failed registry insert is logged, not thrown — a plugin still loads');
}

// --- core's own consumer rows ---
{
  const poolC = createFakePool();
  const dbC = createPostgresClient(poolC);
  await registerPluginKeys(dbC, 'calendar', {
    settingKeys: ['google_calendar_client_id'],
    credentialNames: ['google_calendar_client_secret'],
  });
  assert(
    (await consumersOf(dbC, 'setting', 'google_calendar_client_id')).length === 1,
    'before core registers, calendar is the only consumer of the OAuth client id',
  );

  const count = await registerCoreKeyConsumers(dbC);
  assert(count > 0, 'registerCoreKeyConsumers reports how many rows it attempted');
  assert(
    (await consumersOf(dbC, 'credential', 'google_calendar_client_secret')).includes('core'),
    'core is recorded as a consumer of the OAuth client secret that plugins/calendar declares — without this, purging calendar would stop every Gmail grant',
  );
  assert(
    (await consumersOf(dbC, 'setting', 'google_calendar_client_id')).includes('calendar'),
    'and the declaring package is still a consumer, so the value has two',
  );

  // Re-running must not duplicate or fail.
  await registerCoreKeyConsumers(dbC);
  assert(
    (await consumersOf(dbC, 'credential', 'google_calendar_client_secret')).length === 2,
    'registering core consumers twice is idempotent',
  );
}

// --- the loader passes a plugin's declared names through ---
{
  // A plugin whose info declares names must have them registered without the plugin doing anything
  // itself. This is the contract that makes "add a setting" a one-line edit to its own index.ts.
  const pool4 = createFakePool();
  const db4 = createPostgresClient(pool4);
  const tools = await loadPlugins(
    [
      new URL('../../plugins', import.meta.url).pathname,
      new URL('../../plugins-ext', import.meta.url).pathname,
    ],
    {
      llm: { complete: async () => ({ content: '' }), listModels: async () => [] },
      embeddings: { embed: async () => [] },
      cipher: { encrypt: (v) => v, decrypt: (v) => v },
      db: db4,
      credentials: { resolve: async () => undefined, set: async () => {}, list: async () => [] },
      settings: { get: async () => undefined, set: async () => {} },
      userCredentials: {
        resolve: async () => undefined,
        resolveWithMeta: async () => undefined,
        list: async () => [],
        listUsersWith: async () => [],
        set: async () => {},
        delete: async () => {},
      },
      userIntegrationSettings: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => {},
        list: async () => [],
      },
      userIntegrations: { resolve: async () => undefined },
    },
    { startBackgroundJobs: false },
  );
  assert(tools.length > 0, 'the real plugin directory still loads');
  assert(
    pool4.tables.setting_keys.has('workspace_timezone') === false,
    'a core-owned name a plugin merely reads is not registered by that plugin',
  );
  assert(
    pool4.tables.setting_keys.get('calendar_owner_user_id') === 'calendar',
    'the real calendar plugin registers the setting key it declares on its info',
  );
  // The download source's credential belongs to Books. Books is a drop-in checkout now, so on a
  // clone that never linked it there is nothing to assert — skipped aloud rather than failed.
  if (isInstalled('books')) {
    assert(
      pool4.tables.credential_names.get('irc_server_password') === 'books',
      "the download source's credential is registered under Books, which absorbed the Library package",
    );
  } else {
    skip('books', "the download source's credential is registered under Books");
  }
  assert(
    pool4.tables.user_integration_setting_keys.get('notion_lists_data_source_id') === 'notion',
    'the Notion package registers the per-member integration setting key it reads',
  );

  // The declaration that closes the ntfy trap: the owner and its two readers. The two readers are
  // notifications (host-owned), temporal (host-owned) and seqta (a drop-in checkout). On a clone
  // without the School link the expected set is two, not three — and saying which is missing is
  // what stops the check from quietly testing less.
  {
    const expected = ['notifications', 'temporal', ...(isInstalled('seqta') ? ['seqta'] : [])].sort();
    if (!isInstalled('seqta')) skip('seqta', 'is recorded as a consumer of ntfy_topic');
    const consumers = (await consumersOf(db4, 'credential', 'ntfy_topic')).sort();
    assert(
      consumers.join(',') === expected.join(','),
      `ntfy_topic is recorded as consumed by ${expected.join(', ')} — one value, every reader` +
        (consumers.join(',') === expected.join(',')
          ? ''
          : ` (recorded: ${consumers.join(',') || 'none'})`),
    );
  }
  assert(
    !(await consumersOf(db4, 'credential', 'brave_api_key')).includes('weather'),
    'a package that reads nothing registers no consumer row (weather needs no key)',
  );
}

if (process.exitCode) {
  console.error('\nkey registry verification FAILED');
  process.exit(1);
}
console.log('\nkey registry verification passed');
