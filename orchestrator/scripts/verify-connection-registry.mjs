// Proves the named-connection registry's SQL shaping, redaction, resolution, seed translation,
// per-purpose image activation, Decision Model referencing, and vision selection — against a fake
// pool and a fake credential store, no real Postgres, mirroring verify-provider-credentials.mjs.

import { randomBytes, randomUUID } from 'node:crypto';
import { createFieldCipher } from '../dist/io/fieldCipher.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createLlmConnectionStore } from '../dist/io/llmConnections/store.js';
import { seedLlmConnectionsFromProfiles } from '../dist/io/llmConnections/seed.js';
import { validateInit } from '../dist/io/llmConnections/validation.js';
import { createImageConnectionStore } from '../dist/io/imageConnections/store.js';
import { createDecisionModelStore } from '../dist/io/decisionModels/store.js';
import { listModelsForConnection, listModelsForDraft } from '../dist/server/connections/catalog.js';
import { getVisionConfig, saveVisionConfig, parseVisionModelId, visionModelId } from '../dist/io/vision/visionConfig.js';
import { createImageGenProvider } from '../dist/io/imageGen/index.js';
import { createGenerateImageTool } from '../dist/tools/generateImageTool.js';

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
      return Object.keys(values).map((name) => ({ name, configured: values[name] !== undefined, updatedAt: values[name] ? now() : null }));
    },
    async resolve(name) {
      return values[name];
    },
    async set(name, value) {
      values[name] = value;
    },
  };
}

// A small in-memory table engine for the exact statements the stores issue. It deliberately does
// not parse general SQL; an unexpected statement throws so a drift in the store is caught loudly.
function createFakePool(table, columns) {
  const rows = [];
  return {
    rows,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (/insert into llm_connections/i.test(sql)) {
            const [name, kind, model, api_key_ciphertext, base_url, supports_vision, provider_order, allow_fallbacks, quantizations, reasoning_history] = params;
            const row = {
              id: randomUUID(), name, kind, model, api_key_ciphertext, base_url,
              supports_vision, provider_order: provider_order ? JSON.parse(provider_order) : null,
              allow_fallbacks, quantizations: quantizations ? JSON.parse(quantizations) : null,
              reasoning_history: reasoning_history ?? 'tool-call-turns',
              is_active: false, created_at: now(), updated_at: now(),
            };
            rows.push(row);
            return { rows: [row] };
          }
          if (/insert into image_connections/i.test(sql)) {
            const [name, kind, model, api_key_ciphertext, base_url, width, height, sampling_steps, cfg_scale, sampler_name, purpose] = params;
            const row = {
              id: randomUUID(), name, kind, model, api_key_ciphertext, base_url, width, height,
              sampling_steps, cfg_scale, sampler_name, purpose, is_active: false, created_at: now(), updated_at: now(),
            };
            rows.push(row);
            return { rows: [row] };
          }
          if (/insert into decision_models/i.test(sql)) {
            const [name, provider, connection_id, model] = params;
            const row = { id: randomUUID(), name, provider, connection_id, model, created_at: now(), updated_at: now() };
            rows.push(row);
            return { rows: [{ id: row.id }] };
          }
          if (sql.startsWith('select') && sql.includes('from llm_connections where id = $1')) {
            return { rows: rows.filter((row) => row.id === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from llm_connections where name = $1')) {
            return { rows: rows.filter((row) => row.name === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from llm_connections where is_active')) {
            return { rows: rows.filter((row) => row.is_active) };
          }
          if (sql.startsWith('select') && sql.includes('from llm_connections order by name')) {
            return { rows: [...rows].sort((a, b) => a.name.localeCompare(b.name)) };
          }
          if (sql.startsWith('select') && sql.includes('from image_connections where id = $1')) {
            return { rows: rows.filter((row) => row.id === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from image_connections where is_active and purpose')) {
            return { rows: rows.filter((row) => row.is_active && row.purpose === params[0]) };
          }
          if (sql.startsWith('select') && sql.includes('from image_connections order by purpose')) {
            return { rows: [...rows].sort((a, b) => `${a.purpose}${a.name}`.localeCompare(`${b.purpose}${b.name}`)) };
          }
          if (/^select purpose from image_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ purpose: row.purpose })) };
          }
          if (/select is_active from (llm|image)_connections where id = \$1/i.test(sql)) {
            return { rows: rows.filter((row) => row.id === params[0]).map((row) => ({ is_active: row.is_active })) };
          }
          if (sql.startsWith('select') && sql.includes('from decision_models d left join') && sql.includes('where d.id = $1')) {
            const found = rows.filter((row) => row.id === params[0]);
            return { rows: found };
          }
          if (sql.startsWith('select') && sql.includes('from decision_models d left join')) {
            return { rows: [...rows].sort((a, b) => a.name.localeCompare(b.name)) };
          }
          if (/^update llm_connections set is_active = false/i.test(sql)) {
            for (const row of rows) if (row.id !== params[0]) row.is_active = false;
            return { rows: [] };
          }
          if (/^update llm_connections set is_active = true/i.test(sql)) {
            const found = rows.filter((row) => row.id === params[0]);
            for (const row of found) row.is_active = true;
            return { rows: found.map((row) => ({ id: row.id })) };
          }
          if (/^update image_connections set is_active = false/i.test(sql)) {
            for (const row of rows) if (row.purpose === params[0] && row.id !== params[1]) row.is_active = false;
            return { rows: [] };
          }
          if (/^update image_connections set is_active = true/i.test(sql)) {
            for (const row of rows) if (row.id === params[0]) row.is_active = true;
            return { rows: [] };
          }
          const assignments = (statement) => {
            const setPart = statement.slice(statement.indexOf(' set ') + 5, statement.indexOf(' where '));
            return [...setPart.matchAll(/([a-z_]+) = \$(\d+)/g)].map((match) => ({ name: match[1], index: Number(match[2]) - 1 }));
          };
          if (/^update llm_connections set /i.test(sql)) {
            const found = rows.filter((row) => row.id === params[params.length - 1]);
            for (const row of found) {
              for (const { name, index } of assignments(sql)) {
                let value = params[index];
                if (name === 'provider_order' || name === 'quantizations') value = value === null ? null : JSON.parse(value);
                row[name] = value;
              }
              row.updated_at = now();
            }
            return { rows: found };
          }
          if (/^update image_connections set /i.test(sql)) {
            const found = rows.filter((row) => row.id === params[params.length - 1]);
            for (const row of found) {
              for (const { name, index } of assignments(sql)) row[name] = params[index];
              row.updated_at = now();
            }
            return { rows: found };
          }
          if (/^update decision_models set /i.test(sql)) {
            const found = rows.filter((row) => row.id === params[params.length - 1]);
            for (const row of found) {
              for (const { name, index } of assignments(sql)) row[name] = params[index];
              row.updated_at = now();
            }
            return { rows: found };
          }
          if (/^delete from (llm|image)_connections where id/i.test(sql)) {
            const index = rows.findIndex((row) => row.id === params[0]);
            if (index >= 0) rows.splice(index, 1);
            return { rows: [] };
          }
          if (/^delete from decision_models where id/i.test(sql)) {
            const before = rows.length;
            const index = rows.findIndex((row) => row.id === params[0]);
            if (index >= 0) rows.splice(index, 1);
            return { rows: before > rows.length ? [{ id: params[0] }] : [] };
          }
          throw new Error(`fake pool (${table}) got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
const credentials = createFakeCredentials({
  openrouter_api_key: 'sk-or-shared',
  opencode_go_api_key: 'sk-go-shared',
});

// --- pure validation ---
{
  assert(validateInit({ name: 'x', kind: 'openrouter', model: 'm' }) && true, 'shared-credential kind needs no key');
  assert(validateInit({ name: 'x', kind: 'openrouter', model: 'm' }).reasoningHistory === 'tool-call-turns', 'reasoning history defaults to the middle policy');
  assert(validateInit({ name: 'x', kind: 'openrouter', model: 'm', reasoningHistory: 'enabled' }).reasoningHistory === 'enabled', 'an explicit reasoning history policy is accepted');
  let badReasoning = false;
  try { validateInit({ name: 'x', kind: 'openrouter', model: 'm', reasoningHistory: 'sometimes' }); } catch { badReasoning = true; }
  assert(badReasoning, 'an unknown reasoning history policy is rejected');
  let threw = false;
  try { validateInit({ name: 'x', kind: 'openrouter', model: 'm', apiKey: 'k' }); } catch { threw = true; }
  assert(threw, 'shared-credential kind rejects a per-row key');
  threw = false;
  try { validateInit({ name: 'x', kind: 'anthropic', model: 'm' }); } catch { threw = true; }
  assert(threw, 'per-row kind requires exactly one key source');
  threw = false;
  try { validateInit({ name: 'x', kind: 'openai-compatible', model: 'm', apiKey: 'k' }); } catch { threw = true; }
  assert(threw, 'openai-compatible requires a baseUrl');
  assert(validateInit({ name: 'x', kind: 'openrouter', model: 'm', baseUrl: 'https://ignored' }).baseUrl === 'https://openrouter.ai/api/v1', 'shared kind canonicalizes its endpoint');
  assert(
    validateInit({ name: 'Gemini', kind: 'gemini', model: 'gemini-3.8-flash' }).baseUrl === 'https://generativelanguage.googleapis.com/v1beta/openai',
    'gemini is a shared-credential kind with the canonical OpenAI-compatible endpoint',
  );
}

// --- text connection registry ---
const textPool = createFakePool('llm_connections');
const textDb = createPostgresClient(textPool);
const connections = createLlmConnectionStore(textDb, cipher, credentials, 'session-1');

{
  const row = await connections.create({
    name: 'anthropic-direct',
    kind: 'anthropic',
    model: 'claude-sonnet-4-5',
    apiKey: 'sk-ant-test',
    supportsVision: true,
  });
  assert(row.name === 'anthropic-direct' && row.usesProviderCredential === false, 'create returns a redacted per-row-key connection');
  assert(!JSON.stringify(row).includes('sk-ant-test'), 'redacted row never contains the plaintext key');
  assert(textPool.rows[0].api_key_ciphertext !== 'sk-ant-test', 'the key is stored encrypted');

  const profile = await connections.resolveById(row.id);
  assert(profile?.apiKey === 'sk-ant-test', 'resolveById decrypts the per-row key');
  assert(profile?.supportsVision === true, 'resolveById carries the vision flag');
}

{
  const row = await connections.create({
    name: 'or-router',
    kind: 'openrouter',
    model: 'google/gemini-3.5-flash-lite',
    providerOrder: ['Fireworks', 'DeepInfra'],
    allowFallbacks: true,
    quantizations: ['fp8'],
  });
  assert(row.usesProviderCredential && row.providerCredentialConfigured, 'shared-credential readiness is reported');
  const profile = await connections.resolveById(row.id);
  assert(profile?.kind === 'openrouter' && profile.apiKey === 'sk-or-shared', 'shared credential resolves at point of use');
  assert(profile?.baseUrl === 'https://openrouter.ai/api/v1', 'OpenRouter gets its canonical endpoint');
  assert(profile?.provider?.order?.[0] === 'Fireworks', 'provider routing survives resolution');
}

// --- catalog URL selection: chat and /models are not always the same base ---
{
  const go = await connections.create({ name: 'opencode-go', kind: 'opencode-go', model: 'gemini-4-argon' });
  const profile = await connections.resolveById(go.id);
  assert(profile?.baseUrl === 'https://opencode.ai/inference/go/openai/v1', 'OpenCode Go keeps its inference chat endpoint');
  assert(profile?.modelsBaseUrl === 'https://opencode.ai/zen/go/v1', 'OpenCode Go resolves its catalog from the Zen base');

  const originalFetch = globalThis.fetch;
  let requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return new Response(JSON.stringify({ data: [{ id: 'gemini-4-argon' }, { id: 'deepseek-v4.1-flash' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const saved = await listModelsForConnection(connections, go.id);
    assert(requested[0] === 'https://opencode.ai/zen/go/v1/models', 'a saved OpenCode Go connection lists models from Zen');
    assert(saved?.models.some((model) => model.id === 'deepseek-v4.1-flash'), 'the saved catalog returns the provider ids');

    requested = [];
    const draft = await listModelsForDraft(credentials, { kind: 'opencode-go' });
    assert(requested[0] === 'https://opencode.ai/zen/go/v1/models', 'an unsaved OpenCode Go draft lists models from Zen');
    assert(draft.defaultModel === '', 'a draft catalog has no saved default model to pre-select');

    requested = [];
    await listModelsForConnection(connections, textPool.rows[1].id);
    assert(requested[0] === 'https://openrouter.ai/api/v1/models', 'providers whose catalog shares the chat base still use it');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  await connections.activate(textPool.rows[1].id);
  assert(textPool.rows.filter((row) => row.is_active).length === 1, 'activation keeps exactly one active row');
  assert((await connections.resolveActive())?.connectionName === 'or-router', 'resolveActive returns the activated row');
  assert(await connections.remove(textPool.rows[1].id) === 'is_active', 'an active connection cannot be deleted');
}

{
  const updated = await connections.update(textPool.rows[0].id, { model: 'claude-opus-4-5', supportsVision: false });
  assert(updated?.model === 'claude-opus-4-5' && updated.supportsVision === false, 'update patches metadata without touching the key');
  assert(textPool.rows[0].api_key_ciphertext !== null, 'metadata-only update leaves the ciphertext intact');
  assert(updated?.reasoningHistory === 'tool-call-turns', 'a connection carries the default reasoning history policy');
  const policyUpdated = await connections.update(textPool.rows[0].id, { reasoningHistory: 'enabled' });
  assert(policyUpdated?.reasoningHistory === 'enabled', 'update changes only the reasoning history policy');
  assert((await connections.resolveById(textPool.rows[0].id))?.reasoningHistory === 'enabled', 'the runtime profile carries the stored policy');
}

// --- env seed translation ---
{
  const seedPool = createFakePool('llm_connections');
  const seedStore = createLlmConnectionStore(createPostgresClient(seedPool), cipher, credentials, 'session-2');
  const result = await seedLlmConnectionsFromProfiles(seedStore, {
    deepseek: { kind: 'openai-compatible', model: 'deepseek-v4-flash', apiKey: 'sk-ds', baseUrl: 'https://api.deepseek.com', supportsVision: false, sendsThinkingDisable: true },
    openrouter: { kind: 'openrouter', model: 'google/gemini-3.5-flash-lite', apiKey: 'sk-or', baseUrl: 'https://openrouter.ai/api/v1', supportsVision: true, sendsThinkingDisable: true },
    custom: { kind: 'openai-compatible', model: 'local-model', apiKey: 'sk-local', baseUrl: 'https://local.example/v1', supportsVision: false, sendsThinkingDisable: true, reasoningHistory: 'disabled' },
  }, 'openrouter', ['openrouter']);
  assert(result.created === 3, 'seed creates one row per legacy profile');
  assert(result.activeName === 'openrouter', 'seed keeps the previously active name active');
  assert(seedPool.rows.find((row) => row.name === 'deepseek')?.kind === 'deepseek', 'seed infers DeepSeek from its endpoint');
  assert(seedPool.rows.find((row) => row.name === 'openrouter')?.supports_vision === true, 'seed carries the legacy vision flag');
  assert(seedPool.rows.find((row) => row.name === 'custom')?.kind === 'openai-compatible', 'unknown profiles become per-row-key compatible connections');
  assert(seedPool.rows.find((row) => row.name === 'deepseek')?.reasoning_history === 'tool-call-turns', 'seed defaults reasoning history to the middle policy');
  assert(seedPool.rows.find((row) => row.name === 'custom')?.reasoning_history === 'disabled', 'seed carries a legacy profile reasoning policy');
}

// --- image connections (per-purpose active pointer) ---
{
  const imagePool = createFakePool('image_connections');
  const images = createImageConnectionStore(createPostgresClient(imagePool), cipher);
  const background = await images.create({ name: 'bg', kind: 'runware', model: 'runware:100@1', apiKey: 'rw-1', purpose: 'background' });
  const portrait = await images.create({ name: 'portrait', kind: 'fal-ai', model: 'fal-ai/flux/dev', apiKey: 'fal-1', purpose: 'portrait' });
  const secondBackground = await images.create({ name: 'bg-2', kind: 'openai-images', model: 'gpt-image-1', apiKey: 'oa-1', purpose: 'background' });
  await images.activate(background.id);
  await images.activate(portrait.id);
  assert((await images.resolveActive('background'))?.id === background.id, 'background purpose resolves its own active row');
  assert((await images.resolveActive('portrait'))?.id === portrait.id, 'portrait activation does not disturb background');
  await images.activate(secondBackground.id);
  assert((await images.resolveActive('background'))?.id === secondBackground.id, 'activating a same-purpose rival replaces the background default');
  assert((await images.resolveActive('portrait'))?.id === portrait.id, 'portrait default is untouched by a background switch');
}

// --- image generation runtime resolves the active purpose and sends a provider request ---
{
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ data: [{ taskUUID: captured.body[0].taskUUID, imageURL: 'https://cdn.example/generated.jpg' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const profile = {
    id: 'img-1', name: 'bg', kind: 'runware', model: 'runware:100@1', apiKey: 'rw-key',
    baseUrl: null, width: 1344, height: 768, samplingSteps: 30, cfgScale: 7, samplerName: null, purpose: 'background',
  };
  try {
    const provider = createImageGenProvider(profile);
    const imageUrl = await provider.generate({
      prompt: 'a quiet harbour', negativePrompt: 'blur', model: profile.model, apiKey: profile.apiKey,
      baseUrl: profile.baseUrl, width: profile.width, height: profile.height, seed: 42,
      steps: profile.samplingSteps, cfgScale: profile.cfgScale, samplerName: profile.samplerName,
    });
    assert(imageUrl === 'https://cdn.example/generated.jpg', 'image runtime returns the provider CDN URL');
    assert(captured.url === 'https://api.runware.ai/v1', 'Runware uses its REST endpoint');
    assert(captured.body[0].positivePrompt === 'a quiet harbour' && captured.body[0].seed === 42, 'the request carries prompt and seed');
    assert(captured.body[0].width === 1344 && captured.body[0].height === 768, 'the request carries the connection dimensions');

    const tool = createGenerateImageTool({ async resolveActive(purpose) { return purpose === 'background' ? profile : undefined; } });
    const result = await tool.handler({ prompt: 'a second scene', purpose: 'background' }, { userId: 'u', db: {} });
    assert(result.imageUrl === 'https://cdn.example/generated.jpg' && result.provider === 'runware', 'generate_image resolves the active connection and returns its URL');
    let threw = false;
    try { await tool.handler({ prompt: 'x', purpose: 'portrait' }, { userId: 'u', db: {} }); } catch { threw = true; }
    assert(threw, 'generate_image fails clearly when a purpose has no active connection');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- Decision Models reference a named connection ---
{
  const decisionPool = createFakePool('decision_models');
  const decisionDb = createPostgresClient(decisionPool);
  const store = createDecisionModelStore(decisionDb);
  const native = await store.create({ name: 'Luna', provider: 'openrouter-decisions', model: 'openai/gpt-6-luna-decisions' });
  const linked = await store.create({ name: 'Custom judge', provider: 'llm-connection', connectionId: '00000000-0000-0000-0000-000000000001' });
  assert(native.provider === 'openrouter-decisions' && native.connectionId === null, 'native decision model has no connection reference');
  assert(linked.connectionId === '00000000-0000-0000-0000-000000000001', 'llm-connection decision model keeps its stable connection id');
  const resolved = await store.resolveById(linked.id);
  assert(resolved?.provider === 'llm-connection', 'decision profile rounds-trips the provider kind');
  const updated = await store.update(native.id, { name: 'Luna v2' });
  assert(updated?.name === 'Luna v2', 'decision model update patches metadata');
  assert(await store.remove(linked.id) === 'ok', 'decision model delete reports ok');
}

// --- vision selection is connection-id qualified ---
{
  const settingsMap = new Map();
  const settings = {
    async get(key) { return settingsMap.get(key); },
    async set(key, value) { settingsMap.set(key, value); },
  };
  const models = [
    { id: visionModelId({ connectionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', model: 'gemini-4-argon' }), connectionId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', connectionName: 'go', model: 'gemini-4-argon' },
    { id: visionModelId({ connectionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', model: 'gpt-5-vision' }), connectionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', connectionName: 'openrouter', model: 'gpt-5-vision' },
  ];
  const deps = { settings, models, imageDir: '/tmp/vision' };
  const initial = await getVisionConfig(deps);
  assert(initial.modelId === models[0].id, 'vision config falls back to the first connection');
  await saveVisionConfig(deps, { modelId: models[1].id, fallbackModelId: models[0].id });
  const saved = await getVisionConfig(deps);
  assert(saved.modelId === models[1].id && saved.fallbackModelId === models[0].id, 'vision primary and fallback persist');
  let threw = false;
  try { await saveVisionConfig(deps, { modelId: 'cccccccc-cccc-cccc-cccc-cccccccccccc:model' }); } catch { threw = true; }
  assert(threw, 'vision config rejects a connection this install does not have');
  assert(parseVisionModelId('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:vendor/model:batch')?.model === 'vendor/model:batch', 'only the first colon splits the vision id');
}

if (process.exitCode) {
  console.error('\nconnection registry verification FAILED');
  process.exit(1);
}
console.log('\nconnection registry verification passed');
