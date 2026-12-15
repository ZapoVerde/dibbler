// Proves io/providerCredentials.ts's DB-first/env-fallback-seed/fail-closed-sentinel logic, and
// server/adminServer.ts's request validation — against a fake pool, no real Postgres, mirroring
// verify-field-cipher.mjs and verify-server.mjs's existing style.

import { randomBytes } from 'node:crypto';
import { createFieldCipher } from '../dist/io/fieldCipher.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import {
  CREDENTIAL_NAMES,
  UNMANAGED_SENTINEL,
  createProviderCredentialStore,
} from '../dist/io/providerCredentials.js';
import { withOverriddenApiKeys, withOverriddenSupportsVision, withoutProfiles } from '../dist/io/llm/profiles.js';
import { parseSetCredentialBody, parseVisionCapableProfiles } from '../dist/server/adminServer.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- Fake pool: an in-memory provider_credentials table, plus the registry and consumer rows that
// now decide what list() returns and what isWritable() allows (db/migrations/0113 + 0125) ---
function createFakePool(options = {}) {
  const rowsByName = new Map();
  /** name -> owner. Seeded with the core vocabulary, which is what a real boot would have. */
  const registry = new Map(
    Object.entries(options.registry ?? Object.fromEntries(CREDENTIAL_NAMES.map((n) => [n, 'core']))),
  );
  /** `${kind}:${name}` -> Set(pluginId) */
  const consumers = new Map(
    Object.entries(options.consumers ?? {}).map(([key, ids]) => [key, new Set(ids)]),
  );
  /** Default: every registered core name has `core` as its consumer, which is what boot does. */
  for (const name of registry.keys()) {
    const key = `credential:${name}`;
    if (!consumers.has(key) && registry.get(name) === 'core') consumers.set(key, new Set(['core']));
  }
  return {
    rowsByName,
    registry,
    consumers,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          const q = sql.replace(/\s+/g, ' ').trim();

          if (q.includes('insert into provider_credentials')) {
            const [name, ciphertext, label = null] = params;
            const existing = rowsByName.get(name);
            rowsByName.set(name, {
              ciphertext,
              label: label ?? existing?.label ?? null,
              updated_at: new Date().toISOString(),
            });
            return { rows: [] };
          }
          if (q.includes('select ciphertext from provider_credentials')) {
            const row = rowsByName.get(params[0]);
            return { rows: row ? [{ ciphertext: row.ciphertext }] : [] };
          }
          if (q.includes('delete from provider_credentials')) {
            const had = rowsByName.delete(params[0]);
            return { rows: had ? [{ name: params[0] }] : [] };
          }
          // list(): registry LEFT JOIN value LEFT JOIN consumers, grouped.
          if (q.includes('from credential_names r') && q.includes('left join key_consumers c')) {
            const rows = [...registry.entries()]
              .map(([name, owner]) => {
                const ids = [...(consumers.get(`credential:${name}`) ?? [])].sort();
                const value = rowsByName.get(name);
                return {
                  name,
                  updated_at: value?.updated_at ?? null,
                  label: value?.label ?? null,
                  used_by: ids,
                  owner,
                };
              })
              .sort((a, b) => a.name.localeCompare(b.name));
            return { rows };
          }
          // isWritable(): the same rule as one boolean.
          if (q.includes('as writable')) {
            const name = params[0];
            const owner = registry.get(name);
            const consumed = (consumers.get(`credential:${name}`)?.size ?? 0) > 0;
            return { rows: [{ writable: owner !== undefined && (owner === 'core' || consumed) }] };
          }
          throw new Error(`fake pool got an unexpected query: ${q}`);
        },
        release() {},
      };
    },
  };
}

const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
const pool = createFakePool();
const db = createPostgresClient(pool);
const store = createProviderCredentialStore(db, cipher);

// --- list() before any writes ---
{
  const summaries = await store.list();
  assert(summaries.length === CREDENTIAL_NAMES.length, 'list() returns every registered credential name');
  // The Settings → Credentials table renders from the registry, so a key missing from this list
  // simply has no field to paste into — that is exactly how opencode_go_api_key was unreachable.
  assert(CREDENTIAL_NAMES.includes('opencode_go_api_key'), 'the OpenCode Go key is in the credential vocabulary');
  assert(summaries.some((row) => row.name === 'opencode_go_api_key'), 'list() surfaces the OpenCode Go key row');
  // Same guard for the Hardcover catalogue key: without the vocabulary entry there is no field in
  // Settings to paste the token into, and the recommendation pipeline silently has no catalogue.
  assert(CREDENTIAL_NAMES.includes('hardcover_api_key'), 'the Hardcover catalogue key is in the credential vocabulary');
  assert(summaries.some((row) => row.name === 'hardcover_api_key'), 'list() surfaces the Hardcover key row');
  assert(summaries.every((s) => s.configured === false), 'every credential starts as not configured');
}

// --- list() is registry-driven; writability is the consumer rule ---
{
  const orphanPool = createFakePool({
    registry: { deepseek_api_key: 'core', ex_package_key: 'gone' },
    consumers: { 'credential:deepseek_api_key': ['core'] },
  });
  const orphanStore = createProviderCredentialStore(createPostgresClient(orphanPool), cipher);

  const rows = await orphanStore.list();
  const names = rows.map((row) => row.name);
  assert(names.includes('deepseek_api_key'), 'a core-owned credential is listed');
  assert(
    names.includes('ex_package_key'),
    'a registered name is listed even when its package is gone — "nothing declared may be invisible", so the value can be found and removed',
  );
  assert(
    rows.find((row) => row.name === 'ex_package_key').usedBy.length === 0,
    'and its empty used-by column is what shows the declaring package is gone',
  );
  assert(
    (await orphanStore.isWritable('ex_package_key')) === false,
    'but it is not writable, because a newly stored value would be read by nothing',
  );
  assert((await orphanStore.isWritable('deepseek_api_key')) === true, 'a core-owned name stays writable');
  assert(
    (await orphanStore.isWritable('never_registered')) === false,
    'a name no package ever registered is not writable either — the FK would reject it anyway, and refusing here says why',
  );
}

// --- a package-declared credential is listed and writable ---
{
  // The point of making list() registry-driven: a third-party package's credential must appear in
  // the one list and be settable, with no core constant edit. `hotmail_ics_url` stands in for a
  // stranger's package; it is not in CREDENTIAL_NAMES.
  const pkgPool = createFakePool({
    registry: { brave_api_key: 'web', hotmail_ics_url: 'mailbox' },
    consumers: {
      'credential:brave_api_key': ['web'],
      'credential:hotmail_ics_url': ['mailbox'],
    },
  });
  const pkgStore = createProviderCredentialStore(createPostgresClient(pkgPool), cipher);

  const rows = await pkgStore.list();
  const hotmail = rows.find((row) => row.name === 'hotmail_ics_url');
  assert(hotmail !== undefined, 'a package-declared credential appears in the one list');
  assert(hotmail.usedBy.join(',') === 'mailbox', 'and names the package that consumes it, so "who needs this?" is answerable');
  assert((await pkgStore.isWritable('hotmail_ics_url')) === true, 'and it is writable, even though it is not in the core constant');
  assert(
    !CREDENTIAL_NAMES.includes('hotmail_ics_url'),
    'the test is meaningful: that name is genuinely absent from the TypeScript constant',
  );
}

// --- a shared name lists every consumer ---
{
  const sharedPool = createFakePool({
    registry: { ntfy_topic: 'notifications' },
    consumers: { 'credential:ntfy_topic': ['notifications', 'seqta', 'temporal'] },
  });
  const sharedStore = createProviderCredentialStore(createPostgresClient(sharedPool), cipher);
  const row = (await sharedStore.list()).find((entry) => entry.name === 'ntfy_topic');
  assert(
    row.usedBy.join(',') === 'notifications,seqta,temporal',
    'a name three packages read is one row with three consumers — the column that makes a shared secret legible',
  );
}

// --- resolve() with no row + a real fallback seeds the DB ---
{
  const first = await store.resolve('deepseek_api_key', 'sk-real-fallback-key');
  assert(first === 'sk-real-fallback-key', 'resolve() returns the env fallback when no DB row exists yet');
  assert(pool.rowsByName.has('deepseek_api_key'), 'resolve() seeded the DB with the fallback value');
  assert(
    pool.rowsByName.get('deepseek_api_key').ciphertext !== 'sk-real-fallback-key',
    'the seeded value is stored encrypted, not as plaintext',
  );

  const second = await store.resolve('deepseek_api_key', 'sk-real-fallback-key');
  assert(second === 'sk-real-fallback-key', 'a second resolve() reads the same value back via the DB (decrypted), not the fallback path');
}

// --- resolve() with UNMANAGED_SENTINEL never seeds ---
{
  const result = await store.resolve('openrouter_api_key', UNMANAGED_SENTINEL);
  assert(result === undefined, 'resolve() with the sentinel fallback returns undefined');
  assert(!pool.rowsByName.has('openrouter_api_key'), 'the sentinel fallback never gets written to the DB');
}

// --- resolve() with no row and no fallback ---
{
  const result = await store.resolve('voyage_api_key', undefined);
  assert(result === undefined, 'resolve() with no DB row and no fallback returns undefined');
}

// --- set() upserts, list() reflects it ---
{
  await store.set('hardcover_api_key', 'secret-hardcover-key');
  const summaries = await store.list();
  const hardcover = summaries.find((s) => s.name === 'hardcover_api_key');
  assert(hardcover.configured === true, 'set() makes the credential show as configured');
  assert(hardcover.updatedAt !== null, 'set() records an updatedAt timestamp');

  await store.set('hardcover_api_key', 'rotated-hardcover-key');
  const resolved = await store.resolve('hardcover_api_key', undefined);
  assert(resolved === 'rotated-hardcover-key', 'set() overwrites an existing value (on conflict do update)');
}

// --- list() never leaks plaintext or ciphertext ---
{
  const summaries = await store.list();
  const serialized = JSON.stringify(summaries);
  assert(!serialized.includes('rotated-hardcover-key'), 'list() output never contains a plaintext credential value');
  assert(!serialized.includes(pool.rowsByName.get('hardcover_api_key').ciphertext), 'list() output never contains a raw ciphertext value');
}

// --- withOverriddenApiKeys ---
{
  const raw = JSON.stringify({
    deepseek: { kind: 'openai-compatible', model: 'x', apiKey: 'old-deepseek', baseUrl: 'https://x' },
    openrouter: { kind: 'openai-compatible', model: 'y', apiKey: 'old-openrouter', baseUrl: 'https://y' },
  });
  const merged = JSON.parse(withOverriddenApiKeys(raw, { deepseek: 'new-deepseek', openrouter: undefined }));
  assert(merged.deepseek.apiKey === 'new-deepseek', 'withOverriddenApiKeys overrides the named profile present in overrides');
  assert(merged.deepseek.kind === 'openai-compatible' && merged.deepseek.model === 'x' && merged.deepseek.baseUrl === 'https://x', 'withOverriddenApiKeys leaves kind/baseUrl/model untouched');
  assert(merged.openrouter.apiKey === 'old-openrouter', 'an undefined override leaves that profile\'s existing apiKey untouched');
}

// --- withOverriddenApiKeys (OpenDesign Cloud profile) ---
{
  assert(CREDENTIAL_NAMES.includes('opendesign_api_key'), 'opendesign_api_key is part of the fixed credential vocabulary');
  const raw = JSON.stringify({
    opendesign: { kind: 'openai-compatible', model: 'deepseek-v4.1-flash', apiKey: 'old-opendesign', baseUrl: 'https://amr-link.open-design.ai/v1' },
  });
  const merged = JSON.parse(withOverriddenApiKeys(raw, { opendesign: 'new-opendesign' }));
  assert(merged.opendesign.apiKey === 'new-opendesign', 'withOverriddenApiKeys overrides the opendesign profile');
  assert(merged.opendesign.baseUrl === 'https://amr-link.open-design.ai/v1', 'withOverriddenApiKeys leaves the OpenDesign baseUrl untouched');
}

// --- withOverriddenSupportsVision (Stage 5 — vision) ---
{
  const raw = JSON.stringify({
    deepseek: { kind: 'openai-compatible', model: 'x', apiKey: 'k', baseUrl: 'https://x' },
    openrouter: { kind: 'openai-compatible', model: 'y', apiKey: 'k', baseUrl: 'https://y' },
    anthropic: { kind: 'anthropic', model: 'z', apiKey: 'k' },
  });
  const merged = JSON.parse(withOverriddenSupportsVision(raw, { openrouter: true }));
  assert(merged.openrouter.supportsVision === true, 'withOverriddenSupportsVision sets true on a profile named in flags');
  assert(merged.deepseek.supportsVision === false, 'a profile not named in flags is explicitly set to false, not left unset');
  assert(merged.anthropic.supportsVision === false, 'every profile gets an explicit value, not just the ones in flags');
  assert(merged.openrouter.kind === 'openai-compatible' && merged.openrouter.model === 'y' && merged.openrouter.baseUrl === 'https://y', 'other fields are left untouched');

  const unsetAgain = JSON.parse(withOverriddenSupportsVision(JSON.stringify(merged), {}));
  assert(unsetAgain.openrouter.supportsVision === false, 'an empty flags object clears every profile\'s flag back to false');

  const staleName = JSON.parse(withOverriddenSupportsVision(raw, { 'removed-profile': true }));
  assert(!('removed-profile' in staleName), 'a flags entry naming a profile not present in raw is silently ignored');
}

// --- parseVisionCapableProfiles (server/adminServer.ts) ---
{
  assert(parseVisionCapableProfiles(undefined).length === 0, 'parseVisionCapableProfiles defaults to [] when unset');
  assert(parseVisionCapableProfiles('not json').length === 0, 'parseVisionCapableProfiles defaults to [] on malformed JSON');
  assert(parseVisionCapableProfiles('{"not":"an array"}').length === 0, 'parseVisionCapableProfiles defaults to [] when the JSON is not an array');
  assert(parseVisionCapableProfiles('["a", 5, "b"]').length === 0, 'parseVisionCapableProfiles defaults to [] when any element is not a string');
  const parsed = parseVisionCapableProfiles('["openrouter","anthropic"]');
  assert(parsed.length === 2 && parsed.includes('openrouter') && parsed.includes('anthropic'), 'parseVisionCapableProfiles parses a well-formed JSON array');
}

// --- parseSetCredentialBody ---
{
  assert(parseSetCredentialBody({ name: 'deepseek_api_key', value: 'abc' })?.name === 'deepseek_api_key', 'parseSetCredentialBody accepts a well-formed name with a non-empty value');
  assert(
    parseSetCredentialBody({ name: 'hotmail_ics_url', value: 'abc' })?.name === 'hotmail_ics_url',
    'parseSetCredentialBody no longer gates on the core constant — whether a name is declared is a database question, checked by isWritable',
  );
  assert(parseSetCredentialBody({ name: 'not_a_real_name', value: 'abc' })?.name === 'not_a_real_name', 'a name-shaped string passes the parser; the route refuses what nothing declares');
  assert(parseSetCredentialBody({ name: 'Bad-Name', value: 'abc' }) === undefined, 'a name that is not a SQL-identifier shape is rejected at parse time');
  assert(parseSetCredentialBody({ name: 'deepseek_api_key', value: '' }) === undefined, 'parseSetCredentialBody rejects an empty value');
  assert(parseSetCredentialBody({ name: 'deepseek_api_key' }) === undefined, 'parseSetCredentialBody rejects a missing value');
  assert(parseSetCredentialBody('not an object') === undefined, 'parseSetCredentialBody rejects a non-object body');
  assert(parseSetCredentialBody(null) === undefined, 'parseSetCredentialBody rejects null');
}

if (process.exitCode) {
  console.error('\nprovider credentials verification FAILED');
  process.exit(1);
}
console.log('\nprovider credentials verification passed');


// --- a missing optional credential must not deadlock boot --------------------
// The Go key is pasted in Settings, which needs the process running. Dropping the profile keeps
// every other connection alive and hides Go from the pickers until a key exists, instead of
// refusing to start (which is what made the UI unreachable in the first place).
{
  const profiles = JSON.stringify({
    deepseek: { kind: 'openai-compatible', baseUrl: 'https://api.deepseek.com', model: 'd', apiKey: 'k1' },
    'opencode-go': { kind: 'openai-compatible', baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'gemini-4-argon', apiKey: 'unused-managed-in-db' },
  });

  const dropped = JSON.parse(withoutProfiles(profiles, ['opencode-go']));
  assert(!Object.hasOwn(dropped, 'opencode-go'), 'boot: a profile with no credential is dropped, not fatal');
  assert(Object.hasOwn(dropped, 'deepseek'), 'boot: dropping one profile leaves the others intact');

  // Unknown names must be harmless — callers pass every optional profile unconditionally.
  const untouched = JSON.parse(withoutProfiles(profiles, ['not-configured-here']));
  assert(Object.keys(untouched).length === 2, 'boot: dropping an absent profile is a no-op');
}
