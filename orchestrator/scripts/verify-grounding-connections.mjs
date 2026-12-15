// Proves the grounding-connection family's SQL shaping, readiness signal, first-row activation,
// one-active invariant, and per-call resolution — against a fake pool and a fake credential store,
// no real Postgres, same approach as verify-connection-registry.mjs. The live Gemini call is
// plugins/web's verify-deep-research.mjs; this script stops at the store boundary.

import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createGroundingConnectionStore } from '../dist/io/groundingConnections/store.js';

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

          if (/insert into grounding_connections/i.test(sql)) {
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
          if (/^select is_active from grounding_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ is_active: row.is_active })) };
          }
          if (/^select id from grounding_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ id: row.id })) };
          }
          if (sql.startsWith('select') && sql.includes('from grounding_connections where id = $1')) {
            return { rows: rows.filter((row) => row.id === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from grounding_connections where is_active')) {
            return { rows: rows.filter((row) => row.is_active) };
          }
          if (sql.startsWith('select') && sql.includes('from grounding_connections order by name')) {
            return { rows: [...rows].sort((a, b) => a.name.localeCompare(b.name)) };
          }

          if (/^update grounding_connections set is_active = false/i.test(sql)) {
            for (const row of rows) if (row.id !== params[0]) row.is_active = false;
            return { rows: [] };
          }
          if (/^update grounding_connections set is_active = true/i.test(sql)) {
            for (const row of rows) if (row.id === params[0]) row.is_active = true;
            return { rows: [] };
          }
          if (/^update grounding_connections set /i.test(sql)) {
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
          if (/^delete from grounding_connections where id = \$1/i.test(sql)) {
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

const credentialValues = { gemini_api_key: 'fake-gemini-key' };
const credentials = createFakeCredentials(credentialValues);
const pool = createFakePool();
const store = createGroundingConnectionStore(createPostgresClient(pool), credentials);

// --- first row activates itself; later rows do not steal the default ---
{
  const flash = await store.create({ name: 'Research (Flash)', kind: 'gemini-grounding', model: 'gemini-3.8-flash' });
  assert(flash.isActive, 'the first grounding connection becomes active');
  assert(flash.hasApiKey, 'readiness reflects the shared gemini_api_key');

  const argon = await store.create({ name: 'Research (Argon)', kind: 'gemini-grounding', model: 'gemini-4-argon' });
  assert(!argon.isActive, 'a later grounding connection does not steal the active default');
}

// --- list is sorted and carries readiness, never the key ---
{
  const rows = await store.list();
  assert(rows.length === 2 && rows[0].name === 'Research (Argon)', 'list is ordered by name');
  assert(!('apiKey' in rows[0]), 'the redacted row never carries the key');
  assert(rows.every((row) => row.hasApiKey), 'every row reports the shared credential is configured');
}

// --- switching model is a row edit, which is the whole point of the family ---
{
  const [argon] = (await store.list()).filter((row) => row.name === 'Research (Argon)');
  const updated = await store.update(argon.id, { model: 'gemini-3.5-flash-lite' });
  assert(updated.model === 'gemini-3.5-flash-lite', 'a model change is stored on the row');

  let threw = false;
  try { await store.update(argon.id, { model: '   ' }); } catch { threw = true; }
  assert(threw, 'a blank model is rejected rather than saved');

  let kindThrew = false;
  try { await store.create({ name: 'x', kind: 'not-a-kind', model: 'm' }); } catch { kindThrew = true; }
  assert(kindThrew, 'an unknown kind is rejected by the store, not just the HTTP parser');
}

// --- one active default: activating a row clears the other ---
{
  const rows = await store.list();
  const argon = rows.find((row) => row.name === 'Research (Argon)');
  assert(await store.activate(argon.id), 'activate finds a real row');

  const after = await store.list();
  assert(after.filter((row) => row.isActive).length === 1, 'exactly one row is active after activation');
  assert(after.find((row) => row.name === 'Research (Argon)').isActive, 'the activated row is the active one');
}

// --- resolveActive/resolveById decrypt the shared key and carry the row's model ---
{
  const active = await store.resolveActive();
  assert(active.name === 'Research (Argon)', 'resolveActive returns the active row');
  assert(active.model === 'gemini-3.5-flash-lite', 'resolveActive carries the row model for the provider');
  assert(active.apiKey === 'fake-gemini-key', 'resolveActive resolves the shared key for the provider');

  const byId = await store.resolveById(active.id);
  assert(byId.id === active.id, 'resolveById returns the same row');

  const missing = await store.resolveById(randomUUID());
  assert(missing === undefined, 'resolveById returns undefined for an unknown id');
}

// --- readiness is live: removing the credential flips hasApiKey and leaves apiKey null ---
{
  delete credentialValues.gemini_api_key;
  const rows = await store.list();
  assert(rows.every((row) => !row.hasApiKey), 'hasApiKey goes false when the shared credential is absent');
  const active = await store.resolveActive();
  assert(active.apiKey === null, 'resolveActive yields a null key rather than throwing for the caller to explain');

  credentialValues.gemini_api_key = 'restored-key';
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
