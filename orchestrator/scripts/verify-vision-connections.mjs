// Proves the vision-connection family's SQL shaping, readiness signal, first-row activation,
// one-active invariant, per-call resolution, and the legacy-pointer adoption — against a fake pool
// and fake credential/connection stores, no real Postgres, same approach as
// verify-grounding-connections.mjs. The live model calls are verify-vision.mjs's; this script stops
// at the store and adoption boundary.

import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createVisionConnectionStore } from '../dist/io/visionConnections/store.js';
import { adoptLegacyVisionPointers } from '../dist/io/visionConnections/legacyAdoption.js';
import {
  VISION_KINDS,
  visionBaseUrlFor,
  visionCatalogBaseUrlFor,
  visionCredentialFor,
} from '../dist/io/visionConnections/policy.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const now = () => new Date().toISOString();

function createFakeCredentials(values) {
  return {
    async list() {
      return Object.keys(values).map((name) => ({
        name,
        configured: values[name] !== undefined,
        updatedAt: values[name] ? now() : null,
      }));
    },
    async resolve(name) {
      return values[name];
    },
    async set(name, value) {
      values[name] = value;
    },
  };
}

// An in-memory table for exactly the statements the store issues. An unexpected statement throws so
// a drift in the store is caught loudly rather than silently returning nothing.
function createFakePool() {
  const rows = [];
  return {
    rows,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };

          if (/insert into vision_connections/i.test(sql)) {
            const [name, kind, model] = params;
            const row = {
              id: randomUUID(),
              name,
              kind,
              model,
              is_active: !rows.some((candidate) => candidate.is_active),
              created_at: now(),
              updated_at: now(),
            };
            rows.push(row);
            return { rows: [row] };
          }
          if (/^select is_active from vision_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ is_active: row.is_active })) };
          }
          if (/^select id from vision_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ id: row.id })) };
          }
          if (sql.startsWith('select') && sql.includes('from vision_connections where id = $1')) {
            return { rows: rows.filter((row) => row.id === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from vision_connections where is_active')) {
            return { rows: rows.filter((row) => row.is_active) };
          }
          if (sql.startsWith('select') && sql.includes('from vision_connections order by name')) {
            return { rows: [...rows].sort((a, b) => a.name.localeCompare(b.name)) };
          }

          if (/^update vision_connections set is_active = false/i.test(sql)) {
            for (const row of rows) if (row.id !== params[0]) row.is_active = false;
            return { rows: [] };
          }
          if (/^update vision_connections set is_active = true/i.test(sql)) {
            for (const row of rows) if (row.id === params[0]) row.is_active = true;
            return { rows: [] };
          }
          if (/^update vision_connections set /i.test(sql)) {
            const found = rows.filter((row) => row.id === params[params.length - 1]);
            const setPart = sql.slice(sql.indexOf(' set ') + 5, sql.indexOf(' where '));
            const assignments = [...setPart.matchAll(/([a-z_]+) = \$(\d+)/g)]
              .map((match) => ({ name: match[1], index: Number(match[2]) - 1 }));
            for (const row of found) {
              for (const { name, index } of assignments) {
                if (name === 'updated_at') continue;
                row[name] = params[index];
              }
              row.updated_at = now();
            }
            return { rows: found };
          }
          if (/^delete from vision_connections where id = \$1/i.test(sql)) {
            const index = rows.findIndex((row) => row.id === params[0]);
            if (index >= 0) rows.splice(index, 1);
            return { rows: [] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// --- policy: each kind names a credential and an endpoint, and the two OpenCode kinds differ only
// by endpoint ---
{
  assert(VISION_KINDS.length === 4, 'four vision kinds are registered');
  assert(visionCredentialFor('opencode') === 'opencode_go_api_key', 'pay-as-you-go shares the Go credential');
  assert(visionCredentialFor('opencode-go') === 'opencode_go_api_key', 'the Go row uses the same credential');
  assert(visionBaseUrlFor('opencode') === 'https://opencode.ai/inference/openai/v1', 'pay-as-you-go chats on the Console endpoint');
  assert(visionBaseUrlFor('opencode-go') === 'https://opencode.ai/inference/go/openai/v1', 'the Go row chats on the Go endpoint');
  assert(visionBaseUrlFor('opencode') !== visionBaseUrlFor('opencode-go'), 'the two OpenCode kinds are different endpoints');
  assert(visionCatalogBaseUrlFor('opencode') === 'https://opencode.ai/inference/v1', 'the pay-as-you-go catalog is the Console model list, which includes gemini-4-neon');
  assert(visionCatalogBaseUrlFor('opencode-go') === 'https://opencode.ai/zen/go/v1', 'the Go catalog stays on the Go list');
}

const credentialValues = {
  opencode_go_api_key: 'fake-go-key',
  gemini_api_key: 'fake-gemini-key',
  openrouter_api_key: 'fake-openrouter-key',
};
const credentials = createFakeCredentials(credentialValues);
const pool = createFakePool();
const store = createVisionConnectionStore(createPostgresClient(pool), credentials, 'ses_test');

// --- first row activates itself; later rows do not steal the default ---
{
  const neon = await store.create({ name: 'Reader (Neon)', kind: 'opencode', model: 'gemini-4-neon' });
  assert(neon.isActive, 'the first vision connection becomes active');
  assert(neon.hasApiKey, 'readiness reflects the shared opencode_go_api_key');

  const argon = await store.create({ name: 'Reader (Argon)', kind: 'opencode-go', model: 'gemini-4-argon' });
  assert(!argon.isActive, 'a later vision connection does not steal the active default');
}

// --- list is sorted and carries readiness, never the key ---
{
  const rows = await store.list();
  assert(rows.length === 2 && rows[0].name === 'Reader (Argon)', 'list is ordered by name');
  assert(!('apiKey' in rows[0]), 'the redacted row never carries the key');
  assert(rows.every((row) => row.hasApiKey), 'every row reports its shared credential is configured');
}

// --- switching kind and model is a row edit, which is the point of the family ---
{
  const [argon] = (await store.list()).filter((row) => row.name === 'Reader (Argon)');
  const updated = await store.update(argon.id, { kind: 'opencode', model: 'gemini-4-neon' });
  assert(updated.kind === 'opencode' && updated.model === 'gemini-4-neon', 'kind and model changes are stored on the row');

  let threw = false;
  try { await store.update(argon.id, { model: '   ' }); } catch { threw = true; }
  assert(threw, 'a blank model is rejected rather than saved');

  let kindThrew = false;
  try { await store.create({ name: 'x', kind: 'anthropic', model: 'claude-opus-5' }); } catch { kindThrew = true; }
  assert(kindThrew, 'a kind this family does not serve is rejected by the store, not just the HTTP parser');
}

// --- one active default: activating a row clears the other ---
{
  const rows = await store.list();
  const argon = rows.find((row) => row.name === 'Reader (Argon)');
  assert(await store.activate(argon.id), 'activate finds a real row');

  const after = await store.list();
  assert(after.filter((row) => row.isActive).length === 1, 'exactly one row is active after activation');
  assert(after.find((row) => row.name === 'Reader (Argon)').isActive, 'the activated row is the active one');
}

// --- resolveActive/resolveById resolve the shared key and carry the row's model and endpoint ---
{
  const active = await store.resolveActive();
  assert(active.connectionName === 'Reader (Argon)', 'resolveActive returns the active row');
  assert(active.model === 'gemini-4-neon', 'resolveActive carries the row model for the provider');
  assert(active.apiKey === 'fake-go-key', 'resolveActive resolves the shared key for the provider');
  assert(active.baseUrl === 'https://opencode.ai/inference/openai/v1', 'a pay-as-you-go row resolves the Console endpoint');
  assert(active.modelsBaseUrl === 'https://opencode.ai/inference/v1', 'its catalog base is the Console model list');
  assert(active.headers?.['x-opencode-session'] === 'ses_test', 'OpenCode rows carry the stable session header');
  assert(active.sendsThinkingDisable === false, 'OpenCode rows disable the thinking field');
  assert(active.supportsVision === true, 'a vision row is vision-capable by construction');

  const byId = await store.resolveById(active.connectionId);
  assert(byId.connectionId === active.connectionId, 'resolveById returns the same row');

  const missing = await store.resolveById(randomUUID());
  assert(missing === undefined, 'resolveById returns undefined for an unknown id');
}

// --- a non-OpenCode kind has no session header and no thinking override ---
{
  const gem = await store.create({ name: 'Reader (Google)', kind: 'gemini', model: 'gemini-4-neon' });
  const profile = await store.resolveById(gem.id);  assert(profile.baseUrl === 'https://generativelanguage.googleapis.com/v1beta/openai', 'the gemini kind uses Google’s OpenAI-compatible base');
  assert(profile.headers === undefined, 'a non-OpenCode row sends no session header');
  assert(profile.sendsThinkingDisable === undefined, 'a non-OpenCode row keeps the default thinking behaviour');
  assert(profile.apiKey === 'fake-gemini-key', 'the gemini kind resolves gemini_api_key, not the Go key');
}

// --- readiness is live: removing one credential flips only the rows that need it ---
{
  delete credentialValues.opencode_go_api_key;
  const rows = await store.list();
  assert(rows.filter((row) => row.kind === 'opencode-go' || row.kind === 'opencode').every((row) => !row.hasApiKey),
    'OpenCode rows report the missing key');
  assert(rows.find((row) => row.kind === 'gemini').hasApiKey, 'the Gemini row is unaffected by the Go key');
  credentialValues.opencode_go_api_key = 'restored-key';
}

// --- delete: active is refused, inactive is removed, missing is a soft not_found ---
{
  const rows = await store.list();
  const active = rows.find((row) => row.isActive);
  const inactive = rows.find((row) => !row.isActive);
  assert(await store.remove(active.id) === 'is_active', 'deleting the active row is refused');
  assert(await store.remove(inactive.id) === 'ok', 'deleting an inactive row succeeds');
  assert(await store.remove(inactive.id) === 'not_found', 'deleting it again is a soft not_found');
  assert(await store.activate(randomUUID()) === false, 'activating an unknown id is false');
}

// --- the Vision page's own config prefers the activated row when nothing is stored ---
{
  const { getVisionConfig } = await import('../dist/io/vision/visionConfig.js');
  const emptySettings = { async get() { return undefined; }, async set() {} };
  const config = await getVisionConfig({
    settings: emptySettings,
    models: [
      { id: 'a:first', connectionId: 'a', connectionName: 'First', model: 'first' },
      { id: 'b:activated', connectionId: 'b', connectionName: 'Activated', model: 'activated', isActive: true },
    ],
    imageDir: '/tmp/vision',
  });
  assert(config.modelId === 'b:activated', 'the activated vision row is the default when nothing is stored');

  const first = await getVisionConfig({
    settings: emptySettings,
    models: [
      { id: 'a:first', connectionId: 'a', connectionName: 'First', model: 'first' },
      { id: 'b:second', connectionId: 'b', connectionName: 'Second', model: 'second' },
    ],
    imageDir: '/tmp/vision',
  });
  assert(first.modelId === 'a:first', 'with no activated row the first one is still the fallback');
}

// --- legacy adoption: a chat pointer becomes a vision pointer, an unservable kind clears ---
{
  const settingsStore = new Map();
  const settings = {
    async get(key) { return settingsStore.get(key); },
    async set(key, value) { settingsStore.set(key, value); },
  };
  const chatArgon = randomUUID();
  const chatOpenAi = randomUUID();
  const chatGone = randomUUID();
  const chatConnections = {
    // resolveById deliberately reports the adapter kind, as the real store does, so the test fails if
    // adoption ever goes back to reading the kind from a resolved profile.
    async resolveById(id) {
      if (id === chatArgon) return { connectionId: chatArgon, connectionName: 'opencode-go', kind: 'openai-compatible', model: 'gemini-4-argon' };
      if (id === chatOpenAi) return { connectionId: chatOpenAi, connectionName: 'openai', kind: 'openai-compatible', model: 'gpt-5-vision' };
      return undefined;
    },
    async list() {
      return [
        { id: chatArgon, name: 'opencode-go', kind: 'opencode-go', model: 'gemini-4-argon' },
        { id: chatOpenAi, name: 'openai', kind: 'openai-compatible', model: 'gpt-5-vision' },
      ];
    },
  };
  const adoptionPool = createFakePool();
  const adoptionStore = createVisionConnectionStore(createPostgresClient(adoptionPool), credentials, 'ses_test');

  settingsStore.set('vision_model_id', `${chatArgon}:gemini-4-argon`);
  settingsStore.set('vision_fallback_model_id', `${chatOpenAi}:gpt-5-vision`);
  await adoptLegacyVisionPointers(settings, chatConnections, adoptionStore);

  const rows = await adoptionStore.list();
  assert(rows.length === 1, 'only the servable chat kind was adopted; the openai-compatible row was not invented');
  assert(rows[0].name === 'opencode-go' && rows[0].kind === 'opencode-go' && rows[0].model === 'gemini-4-argon',
    'the adopted row keeps the chat row’s provider and the pointer’s model');
  const primary = await settings.get('vision_model_id');
  assert(primary === `${rows[0].id}:gemini-4-argon`, 'the primary pointer was rewritten to the vision row');
  assert(await settings.get('vision_fallback_model_id') === '', 'the unservable fallback pointer was cleared');

  // Idempotent, and the same-name row is reused rather than duplicated.
  await adoptLegacyVisionPointers(settings, chatConnections, adoptionStore);
  assert((await adoptionStore.list()).length === 1, 'a second adoption pass is a no-op');

  // A pointer naming nothing at all is cleared.
  settingsStore.set('vision_model_id', `${chatGone}:whatever`);
  await adoptLegacyVisionPointers(settings, chatConnections, adoptionStore);
  assert(await settings.get('vision_model_id') === '', 'a pointer naming nothing this install has is cleared');
}
