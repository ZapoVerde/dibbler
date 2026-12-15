// Integration test for the two pieces that make Dibbler "dynamic like ST": the plugin loader
// actually discovering and importing the real, compiled document-ingestion plugin from disk
// (not a fake), and the HTTP server round-tripping a real request through it end to end,
// including auth. LLM/embeddings are still stubs (no live network in this sandbox), but
// everything else — dynamic import, HTTP, JSON parsing, SSE framing — is exercised for real.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createStubEmbeddingRuntime } from '@dibbler/orchestrator/embeddings-stub';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../dist/orchestrator/pluginLoader.js';
import { composeRoutes } from '../dist/orchestrator/pluginRoutes.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { createApiKeyStore } from '../dist/server/apiKeyStore.js';
import { startHttpServer } from '../dist/server/httpServer.js';
import { createStubLlmProvider } from '../dist/io/llm/stub.js';
import { createStubEmbeddingProvider } from '../dist/io/embeddings/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createFieldCipher } from '../dist/io/fieldCipher.js';
import { createOAuthStateSigner } from '../dist/io/oauthState.js';
import { CREDENTIAL_NAMES } from '../dist/io/providerCredentials.js';
import { randomBytes } from 'node:crypto';
import { isInstalled, skip } from './plugin-roots.mjs';

const testCipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });

// handleAdminSettingsGet falls back to this when the fake settings store has no row yet — set
// deterministically rather than relying on whatever happens to be in the test process's env.
process.env.DIBBLER_LLM_ACTIVE_PROFILE = 'deepseek';

// Real LlmProfile shapes (not fakes) — handleAdminSettingsModels builds a real adapter
// (createLlmProviderForProfile) around whichever one it's asked about, so these need real-shaped
// baseUrls for the mocked-fetch model-catalog test further down to intercept.
const llmProfiles = {
  deepseek: {
    kind: 'openai-compatible',
    model: 'deepseek-v4-flash',
    apiKey: 'sk-test-deepseek',
    baseUrl: 'https://example.invalid/deepseek',
  },
  openrouter: {
    kind: 'openai-compatible',
    model: 'google/gemini-3.5-flash-lite',
    apiKey: 'sk-test-openrouter',
    baseUrl: 'https://example.invalid/openrouter',
  },
};


// A minimal in-memory registry shaped like LlmConnectionStore. The admin-settings tests below run
// against the same rows the real store would return; no SQL is involved in this suite.
const llmConnectionRows = Object.entries(llmProfiles).map(([name, profile], index) => ({
  id: `conn-${name}`,
  name,
  kind: profile.kind,
  model: profile.model,
  baseUrl: profile.baseUrl ?? null,
  supportsVision: false,
  usesProviderCredential: false,
  providerCredentialConfigured: true,
  providerOrder: null,
  allowFallbacks: true,
  quantizations: null,
  isActive: name === 'deepseek',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  _index: index,
}));
const llmConnections = {
  rows: llmConnectionRows,
  async list() { return llmConnectionRows.map(({ _index, ...row }) => ({ ...row })); },
  async resolveById(id) {
    const row = llmConnectionRows.find((candidate) => candidate.id === id);
    return row ? { ...llmProfiles[row.name], connectionId: row.id, connectionName: row.name, model: row.model } : undefined;
  },
  async resolveByName(name) {
    const row = llmConnectionRows.find((candidate) => candidate.name === name);
    return row ? { ...llmProfiles[row.name], connectionId: row.id, connectionName: row.name, model: row.model } : undefined;
  },
  async resolveActive() {
    const row = llmConnectionRows.find((candidate) => candidate.isActive);
    return row ? { ...llmProfiles[row.name], connectionId: row.id, connectionName: row.name, model: row.model } : undefined;
  },
  async update(id, patch) {
    const row = llmConnectionRows.find((candidate) => candidate.id === id);
    if (!row) return undefined;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.model !== undefined) row.model = patch.model;
    if (patch.supportsVision !== undefined) row.supportsVision = patch.supportsVision;
    row.updatedAt = '2026-01-02T00:00:00.000Z';
    const { _index, ...value } = row;
    return { ...value };
  },
  async activate(id) {
    const row = llmConnectionRows.find((candidate) => candidate.id === id);
    if (!row) return false;
    for (const candidate of llmConnectionRows) candidate.isActive = candidate.id === id;
    return true;
  },
  async create(init) {
    const row = {
      id: `conn-created-${llmConnectionRows.length + 1}`,
      name: init.name,
      kind: init.kind,
      model: init.model,
      baseUrl: init.baseUrl ?? null,
      supportsVision: init.supportsVision === true,
      usesProviderCredential: !['anthropic', 'openai-compatible'].includes(init.kind),
      providerCredentialConfigured: true,
      providerOrder: init.providerOrder ?? null,
      allowFallbacks: init.allowFallbacks !== false,
      quantizations: init.quantizations ?? null,
      isActive: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    llmConnectionRows.push(row);
    const { _index, ...value } = row;
    return { ...value };
  },
  async remove(id) {
    const index = llmConnectionRows.findIndex((row) => row.id === id);
    if (index < 0) return 'not_found';
    if (llmConnectionRows[index].isActive) return 'is_active';
    llmConnectionRows.splice(index, 1);
    return 'ok';
  },
};

// A minimal in-memory registry shaped like VisionConnectionStore. The Vision page and read_image
// resolve their reader here, not from llmConnectionRows — that separation is the point of the family,
// so the fixture keeps them apart too.
const visionConnectionRows = [
  {
    id: 'conn-vision-neon',
    name: 'Reader (Neon)',
    kind: 'opencode',
    model: 'gemini-4-neon',
    hasApiKey: true,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'conn-vision-argon',
    name: 'Reader (Argon)',
    kind: 'opencode-go',
    model: 'gemini-4-argon',
    hasApiKey: true,
    isActive: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const visionConnections = {
  rows: visionConnectionRows,
  async list() { return visionConnectionRows.map((row) => ({ ...row })); },
  async resolveById(id) {
    const row = visionConnectionRows.find((candidate) => candidate.id === id);
    return row ? { ...llmProfiles.deepseek, connectionId: row.id, connectionName: row.name, model: row.model } : undefined;
  },
  async resolveActive() {
    const row = visionConnectionRows.find((candidate) => candidate.isActive);
    return row ? { ...llmProfiles.deepseek, connectionId: row.id, connectionName: row.name, model: row.model } : undefined;
  },
  async create(init) {
    const row = {
      id: `conn-vision-created-${visionConnectionRows.length + 1}`,
      name: init.name,
      kind: init.kind,
      model: init.model,
      hasApiKey: true,
      isActive: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    visionConnectionRows.push(row);
    return { ...row };
  },
  async update(id, patch) {
    const row = visionConnectionRows.find((candidate) => candidate.id === id);
    if (!row) return undefined;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.kind !== undefined) row.kind = patch.kind;
    if (patch.model !== undefined) row.model = patch.model;
    row.updatedAt = '2026-01-02T00:00:00.000Z';
    return { ...row };
  },
  async activate(id) {
    const row = visionConnectionRows.find((candidate) => candidate.id === id);
    if (!row) return false;
    for (const candidate of visionConnectionRows) candidate.isActive = candidate.id === id;
    return true;
  },
  async remove(id) {
    const index = visionConnectionRows.findIndex((row) => row.id === id);
    if (index < 0) return 'not_found';
    if (visionConnectionRows[index].isActive) return 'is_active';
    visionConnectionRows.splice(index, 1);
    return 'ok';
  },
};

// A hand-rolled fake satisfying ProviderCredentialStore's shape directly — this suite is testing
// the HTTP wiring (adminServer.ts, httpServer.ts's routes/auth), not providerCredentials.ts's own
// DB logic, which verify-provider-credentials.mjs already covers against a fake pool.
function createFakeCredentialStore() {
  const values = new Map();
  return {
    setCalls: [],
    async list() {
      return CREDENTIAL_NAMES.map((name) => ({
        name,
        configured: values.has(name),
        updatedAt: values.has(name) ? '2026-01-01T00:00:00.000Z' : null,
        label: null,
        usedBy: ['core'],
      }));
    },
    async resolve(name) {
      return values.get(name);
    },
    // The route consults this before writing: a name no installed package declares is refused
    // (docs/extensions.md §1). The fake says yes to the core vocabulary, which is what a boot with
    // the real packages registers.
    async isWritable(name) {
      return CREDENTIAL_NAMES.includes(name);
    },
    async set(name, value) {
      values.set(name, value);
      this.setCalls.push({ name, value });
    },
  };
}

// A hand-rolled fake satisfying OrchestratorSettingsStore's shape directly — this suite is testing
// the HTTP wiring (adminServer.ts, httpServer.ts's routes/auth), not orchestratorSettings.ts's own
// DB logic.
function createFakeSettingsStore() {
  const values = new Map();
  return {
    setCalls: [],
    async get(key) {
      return values.get(key);
    },
    async set(key, value) {
      values.set(key, value);
      this.setCalls.push({ key, value });
    },
  };
}

// A hand-rolled fake satisfying AccessIdentityResolver's shape directly — this suite is testing
// httpServer.ts's own auth-path wiring (Access-header-first, Bearer-key fallback), not
// accessIdentity.ts's real JWT/JWKS verification, which verify-access-identity.mjs already covers
// against a real local JWKS endpoint and real signatures.
function createFakeAccessIdentityResolver() {
  const calls = [];
  return {
    calls,
    async userIdForAccessJwt(jwt) {
      calls.push(jwt);
      if (jwt === 'valid-access-jwt') return '33333333-3333-3333-3333-333333333333';
      if (jwt === 'non-admin-access-jwt') return '44444444-4444-4444-4444-444444444444';
      return undefined;
    },
  };
}

// A hand-rolled fake satisfying ChatSessionStore's shape directly — this suite is testing
// httpServer.ts's own route wiring and the chat_id persistence hook, not chatSessions.ts's real
// SQL, which verify-chat-sessions.mjs already covers against a fake pool.
function createFakeChatSessionStore() {
  const sessions = new Map();
  const messagesByChat = new Map();
  const folders = new Map();
  let counter = 0;
  const newId = (prefix) => `${prefix}-${++counter}`;

  // The wire shape a real getChat/recordSwipe/cycleSwipe returns: swipe metadata only when the
  // message actually has variants, activeSwipeId omitted when canonical. Kept in one place so the
  // route tests exercise the same shape the real store produces.
  const shape = (m) => {
    const variants = m.variants ?? [];
    const index = m.activeSwipeId ? variants.findIndex((v) => v.id === m.activeSwipeId) : -1;
    return {
      messageId: m.messageId,
      role: m.role,
      content: m.content,
      reasoning: m.reasoning,
      thumbnails: [],
      createdAt: m.createdAt,
      ...(index >= 0 ? { swipes: { index, count: variants.length }, activeSwipeId: m.activeSwipeId } : {}),
    };
  };
  const findMessage = (userId, chatId, messageId) => {
    const row = sessions.get(chatId);
    if (!row || row.userId !== userId) return undefined;
    return (messagesByChat.get(chatId) ?? []).find((m) => m.messageId === messageId);
  };
  const applyVariant = (message, content, reasoning) => {
    if (!message.variants) message.variants = [];
    if (!message.activeSwipeId) {
      message.variants.push({ id: newId('swipe'), content: message.content, reasoning: message.reasoning });
    }
    const variant = { id: newId('swipe'), content, reasoning };
    message.variants.push(variant);
    message.content = content;
    message.reasoning = reasoning;
    message.activeSwipeId = variant.id;
  };

  return {
    sessions,
    async listChats(userId, opts = {}) {
      let rows = [...sessions.values()].filter((s) => s.userId === userId);
      if (opts.search) {
        const q = opts.search.toLowerCase();
        rows = rows.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            (messagesByChat.get(s.chatId) ?? []).some((m) => m.content.toLowerCase().includes(q)),
        );
      }
      if (opts.folderId) rows = rows.filter((s) => s.folderId === opts.folderId);
      return rows
        .map((s) => ({ chatId: s.chatId, title: s.title, folderId: s.folderId, updatedAt: s.updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async createChat(userId, init = {}) {
      const chatId = newId('chat');
      const row = {
        chatId,
        userId,
        title: init.title ?? 'New chat',
        folderId: init.folderId ?? null,
        params: {},
        toolNames: null,
        canvasNoteId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      sessions.set(chatId, row);
      messagesByChat.set(chatId, []);
      return row;
    },
    async getChat(userId, chatId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== userId) return undefined;
      return { session: row, messages: (messagesByChat.get(chatId) ?? []).map(shape) };
    },
    async updateChat(userId, chatId, patch) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== userId) return undefined;
      if (patch.title !== undefined) row.title = patch.title;
      if (patch.folderId !== undefined) row.folderId = patch.folderId;
      if (patch.params !== undefined) row.params = patch.params;
      if (patch.toolNames !== undefined) row.toolNames = patch.toolNames;
      if (patch.canvasNoteId !== undefined) row.canvasNoteId = patch.canvasNoteId;
      row.updatedAt = new Date().toISOString();
      return row;
    },
    async deleteChat(userId, chatId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== userId) return false;
      sessions.delete(chatId);
      messagesByChat.delete(chatId);
      return true;
    },
    async appendMessages(userId, chatId, messages) {
      const arr = messagesByChat.get(chatId) ?? [];
      // A monotonic counter, not wall-clock time — two messages appended in the same call (or
      // the same millisecond) must still sort deterministically, the exact real-Postgres bug
      // clock_timestamp() fixed in chatSessions.ts itself (see appendMessages there).
      for (const m of messages) {
        arr.push({
          messageId: newId('msg'),
          role: m.role,
          content: m.content,
          reasoning: m.reasoning,
          createdAt: ++counter,
          // New rows are canonical — same null default the real column has.
          variants: [],
          activeSwipeId: null,
        });
      }
      messagesByChat.set(chatId, arr);
      const row = sessions.get(chatId);
      if (row) row.updatedAt = new Date().toISOString();
    },
    async recordSwipe(userId, chatId, messageId, newContent, reasoning) {
      const message = findMessage(userId, chatId, messageId);
      if (!message) return undefined;
      applyVariant(message, newContent, reasoning);
      return shape(message);
    },
    async cycleSwipe(userId, chatId, messageId, direction) {
      const message = findMessage(userId, chatId, messageId);
      if (!message) return undefined;
      const variants = message.variants ?? [];
      const index = message.activeSwipeId ? variants.findIndex((v) => v.id === message.activeSwipeId) : -1;
      if (direction === 'prev') {
        if (index <= 0) return { status: 'no_earlier_swipe' };
        const target = variants[index - 1];
        message.content = target.content;
        message.reasoning = target.reasoning;
        message.activeSwipeId = target.id;
        return { status: 'switched', message: shape(message) };
      }
      if (index === -1 || index === variants.length - 1) return { status: 'needs_regenerate' };
      const target = variants[index + 1];
      message.content = target.content;
      message.reasoning = target.reasoning;
      message.activeSwipeId = target.id;
      return { status: 'switched', message: shape(message) };
    },
    async editMessageContent(userId, chatId, messageId, newContent) {
      const message = findMessage(userId, chatId, messageId);
      if (!message) return undefined;
      if (message.content === newContent) return shape(message);
      applyVariant(message, newContent, undefined);
      return shape(message);
    },
    async forkChat(userId, chatId, forkFromMessageId, title) {
      const parent = sessions.get(chatId);
      if (!parent || parent.userId !== userId) return undefined;
      const arr = messagesByChat.get(chatId) ?? [];
      const idx = arr.findIndex((m) => m.messageId === forkFromMessageId);
      if (idx === -1) return undefined;
      const forkId = newId('chat');
      const row = {
        ...parent,
        chatId: forkId,
        title: title ?? `Fork of ${parent.title}`,
        parentChatId: chatId,
        forkMessageId: forkFromMessageId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      sessions.set(forkId, row);
      messagesByChat.set(
        forkId,
        // A fork starts canonical: active content/reasoning only, no variant history (matching
        // io/chatSessions.ts's forkChat and the real active_swipe_id null default).
        arr.slice(0, idx + 1).map((m) => ({
          ...m,
          messageId: newId('msg'),
          variants: [],
          activeSwipeId: null,
        })),
      );
      return row;
    },
    async deleteMessage(userId, chatId, messageId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== userId) return false;
      const arr = messagesByChat.get(chatId) ?? [];
      const idx = arr.findIndex((m) => m.messageId === messageId);
      if (idx === -1) return false;
      arr.splice(idx, 1);
      return true;
    },
    async truncateMessagesFrom(userId, chatId, messageId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== userId) return false;
      const arr = messagesByChat.get(chatId) ?? [];
      const target = arr.find((m) => m.messageId === messageId);
      if (!target) return false;
      messagesByChat.set(
        chatId,
        arr.filter((m) => m.createdAt < target.createdAt),
      );
      return true;
    },
    async listFolders(userId) {
      return [...folders.values()].filter((f) => f.userId === userId);
    },
    async createFolder(userId, init) {
      const folderId = newId('folder');
      const row = { folderId, userId, name: init.name, parentId: init.parentId ?? null };
      folders.set(folderId, row);
      return row;
    },
    async updateFolder(userId, folderId, patch) {
      const row = folders.get(folderId);
      if (!row || row.userId !== userId) return undefined;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.parentId !== undefined) row.parentId = patch.parentId;
      return row;
    },
    async deleteFolder(userId, folderId) {
      const row = folders.get(folderId);
      if (!row || row.userId !== userId) return false;
      folders.delete(folderId);
      for (const s of sessions.values()) if (s.folderId === folderId) s.folderId = null;
      return true;
    },
  };
}

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const inserts = [];
  return {
    inserts,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }
          if (sql.includes('insert into unstructured_notes')) {
            inserts.push({ scopedUserId, params });
            return { rows: [{ note_id: 'fake-note-id-1' }] };
          }
          // principles.md §14's gate (io/llm/llmGate.ts) logs every LLM call it makes,
          // 'chat'-kind included — every runTurn/generateChatTitle call this file drives goes
          // through it now (httpServer.ts wraps both the boot-time llm and any per-chat profile
          // override), so this fake pool needs to accept the log write even though nothing here
          // asserts on its contents (that's verify-llm-gate.mjs's job).
          if (sql.includes('insert into llm_calls')) {
            return { rows: [] };
          }
          // /v1/whoami now resolves the effective admin role (0097) so the frontend knows whether
          // to offer user management and the Usage page's Household tab, plus the literal
          // private-sections flag (`flagged`, which gates the private Urge/Quotes sections).
          //
          // The Access identity resolves to an admin; the bearer-key member does not (i.e. this
          // fixture models a household where somebody else is already flagged). Both readings are
          // deliberately different so the two code paths cannot be confused for one another.
          if (sql.includes('as is_admin')) {
            return { rows: [{ is_admin: params[0] === '33333333-3333-3333-3333-333333333333' }] };
          }
          if (sql.includes('select private_sections from users')) {
            return { rows: [{ private_sections: false }] };
          }
          // docs/chat-memory.md: handleChatCompletions' buildChatMemorySystemPrompt reads both of
          // these on every persisted-session turn now — empty is a legitimate, common answer (no
          // household memory or per-chat digest yet), nothing here asserts on their contents.
          if (sql.includes('select content from workspace_memory') || sql.includes('select content from chat_memory_entries')) {
            return { rows: [] };
          }
          // Every plugin that owns a setting/credential name declares it on `info`, and loadPlugins
          // registers those into the key registry (orchestrator/src/orchestrator/keyRegistry.ts,
          // migration 0113) before calling registerTools. This loader test runs the real plugins, so
          // it must accept those inserts; nothing here asserts on their contents — the registry's own
          // contract is exercised by verify-key-registry.mjs.
          if (
            sql.includes('insert into setting_keys') ||
            sql.includes('insert into credential_names') ||
            sql.includes('insert into user_credential_names') ||
            sql.includes('insert into user_integration_setting_keys')
          ) {
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// --- Part 1: the loader against the real plugins/ directory ---
// startBackgroundJobs: false — this only tests loadPlugins/registerTools discovery, not
// background-job behavior. Without it, temporal/calendar's real setInterval pollers would run
// against createFakePool() forever (it only recognizes a few query shapes), throwing on every
// tick and keeping the process alive indefinitely instead of letting this script finish.
// Both roots, matching the loader's own default: a drop-in checkout is as real as a host package.
const realPluginsDir = [
  new URL('../../plugins', import.meta.url).pathname,
  new URL('../../plugins-ext', import.meta.url).pathname,
];
const realTools = await loadPlugins(
  realPluginsDir,
  {
    llm: createStubLlmProvider([]), // registerTools() itself makes no LLM calls, just wiring
    embeddings: createStubEmbeddingRuntime({ dimension: 8 }),
    cipher: testCipher,
    notion: undefined,
    db: createPostgresClient(createFakePool()),
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
  },
  { startBackgroundJobs: false },
);
assert(
  realTools.some((t) => t.definition.name === 'ingest_note'),
  'loadPlugins discovers and dynamically imports the real document-ingestion plugin from disk',
);
// The Library tools live in Books, which is a drop-in checkout since its extraction. On a clone that
// never linked it, there is nothing to assert — skipped aloud so a green run states what it covered.
if (isInstalled('books')) {
  assert(
    realTools.some((t) => t.definition.name === 'search_library') &&
      realTools.some((t) => t.definition.name === 'download_library_book') &&
      realTools
        .filter((t) => t.definition.name === 'search_library_bot' || t.definition.name === 'download_library_book_bot')
        .every((t) => t.hidden),
    'the real IRC plugin exposes only the general Library tools to the agent',
  );
} else {
  skip('books', 'the Library tools are exposed and their bot variants are hidden');
}

// --- Part 2: a broken plugin is skipped, not fatal ---
{
  const scratchDir = mkdtempSync(join(tmpdir(), 'dibbler-plugin-check-'));
  const badPluginDir = join(scratchDir, 'broken-plugin', 'dist');
  mkdirSync(badPluginDir, { recursive: true });
  writeFileSync(join(badPluginDir, 'index.js'), "throw new Error('boom at import time');\n");

  const goodPluginDir = join(scratchDir, 'good-plugin', 'dist');
  mkdirSync(goodPluginDir, { recursive: true });
  writeFileSync(
    join(goodPluginDir, 'index.js'),
    "export const info = { id: 'good-plugin', name: 'Good', description: 'x' };\n" +
      'export async function registerTools() { return [{ definition: { name: "noop", description: "x", parameters: {} }, handler: async () => ({}) }]; }\n',
  );

  const tools = await loadPlugins(scratchDir, { llm: null, embeddings: null, cipher: null, notion: undefined });
  assert(
    tools.some((t) => t.definition.name === 'noop'),
    'a broken sibling plugin does not prevent a good plugin from loading',
  );
  assert(tools.length === 1, 'only the good plugin contributed tools — the broken one was skipped, not crashed past');

  rmSync(scratchDir, { recursive: true, force: true });
}

// --- Part 3: the HTTP server, end to end, including auth ---
// One full round (tool call + final answer) scripted per request that reaches runTurn below —
// two for the original non-streaming/streaming pair, two more for the Cloudflare-Access-auth
// requests added alongside them — sharing this one long-lived stub instance the same way a real
// server shares one LlmProvider across requests.
const stub = createStubLlmProvider([
  { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c1', name: 'echo', arguments: { x: 1 } }] },
  { message: { role: 'assistant', content: 'final answer' }, toolCalls: [] },
  { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c2', name: 'echo', arguments: { x: 2 } }] },
  { message: { role: 'assistant', content: 'final answer' }, toolCalls: [] },
  { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c3', name: 'echo', arguments: { x: 3 } }] },
  { message: { role: 'assistant', content: 'final answer' }, toolCalls: [] },
  { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c4', name: 'echo', arguments: { x: 4 } }] },
  { message: { role: 'assistant', content: 'final answer' }, toolCalls: [] },
]);
// Stand in for the real live façade's identity: the active row's id/model. Without these the turn
// path correctly decides the provider cannot be the live one and builds a throwaway provider from
// the fake connection, which would try to reach example.invalid.
const llm = { ...stub, connectionId: 'conn-deepseek', model: 'deepseek-v4-flash' };
const echoTool = {
  definition: { name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } },
  handler: async (args) => args,
};
const pool = createFakePool();
const db = createPostgresClient(pool);
const tools = createToolRegistry([echoTool]);
const apiKeys = createApiKeyStore('good-key:11111111-1111-1111-1111-111111111111');
const credentials = createFakeCredentialStore();
const settings = createFakeSettingsStore();
const accessIdentity = createFakeAccessIdentityResolver();
const chats = createFakeChatSessionStore();
const restartCalls = [];


function createFakeGmail() {
  return {
    async searchMessages() {
      return [
        {
          id: 'mail-1',
          threadId: 'thread-1',
          from: 'Ms Teacher <teacher@example.edu.au>',
          to: 'parent@example.com',
          subject: 'Test email',
          date: '2026-10-28T09:00:00.000Z',
          snippet: 'A short snippet',
          labels: ['INBOX'],
        },
      ];
    },
  };
}



const server = startHttpServer({
    routes: composeRoutes(),
  llm,
  db,
  tools,
  apiKeys,
  accessIdentity,
  chats,
  adminApiKey: 'the-admin-key',
  credentials,
  settings,
  userIntegrations: {
    gmail: async () => createFakeGmail(),
    googleCalendar: async () => undefined,
    notion: async () => undefined,
  },
  llmProfiles,
  llmConnections,
  visionConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
  visionCatalog: {
    list: async (connections) =>
      connections.map((c) => ({
        connectionId: c.connectionId,
        connectionName: c.connectionName,
        defaultModel: c.defaultModel,
        // The stub catalog advertises a second model so the picker test can prove the page offers
        // more than each row's configured default (the old one-model-per-connection shape).
        models: [{ id: c.defaultModel }, { id: 'gemini-4-carbon' }],
      })),
  },
  llmForVisionModel: () => llm,
  visionImageDir: '/tmp/dibbler-vision-test',
  artifacts: {
    async save() {
      throw new Error('not exercised by verify-server');
    },
    async get(_userId, artifactId) {
      if (artifactId !== '99999999-9999-9999-9999-999999999999') return undefined;
      return { artifactId, filename: 'chart.svg', mimeType: 'image/svg+xml', bytes: Buffer.from('<svg/>') };
    },
  },
  modelName: 'dibbler',
  port: 0,
  triggerRestart: () => restartCalls.push(Date.now()),
});
await new Promise((resolve) => server.once('listening', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const modelsRes = await fetch(`${base}/v1/models`);
const modelsBody = await modelsRes.json();
assert(modelsRes.status === 200 && modelsBody.data?.[0]?.id === 'dibbler', 'GET /v1/models returns the dibbler model entry');

const healthRes = await fetch(`${base}/healthz`);
assert(healthRes.status === 200, 'GET /healthz returns 200');

// Vision tab's config route: proves the route is wired and that it reads the settings store rather
// than env. The ingest path needs a real provider and DB, so it is covered by the live deploy check
// and by verify-vision.mjs's reader/fallback tests, not here.
const visionCfgRes = await fetch(`${base}/v1/vision/config`, { headers: { authorization: 'Bearer good-key' } });
const visionCfg = await visionCfgRes.json();
assert(visionCfgRes.status === 200, 'GET /v1/vision/config returns 200');
assert(visionCfg.models?.[0]?.id === 'conn-vision-neon:gemini-4-neon', 'GET /v1/vision/config lists the configured vision models');
assert(typeof visionCfg.prompt === 'string' && visionCfg.prompt.length > 0, 'GET /v1/vision/config returns a usable default prompt');
assert(visionCfg.fallbackModelId === null, 'GET /v1/vision/config defaults to no fallback');

// The pickers need the connection's real catalog: one entry per connection could only ever name the
// model DIBBLER_LLM_PROFILES configured, which is why a different model was unselectable.
const visionModelsRes = await fetch(`${base}/v1/vision/models`, { headers: { authorization: 'Bearer good-key' } });
const visionModelsBody = await visionModelsRes.json();
assert(visionModelsRes.status === 200, 'GET /v1/vision/models returns 200');
assert(visionModelsBody.profiles?.[0]?.models?.length === 2, 'GET /v1/vision/models lists more than the configured model');
assert(
  visionModelsBody.profiles?.[0]?.models?.some((m) => m.id === 'gemini-4-carbon'),
  'GET /v1/vision/models exposes models beyond the configured one',
);
const anonModelsRes = await fetch(`${base}/v1/vision/models`);
assert(anonModelsRes.status === 401, 'GET /v1/vision/models is auth-gated like the rest of /v1/vision');

// Artifact route: authenticated by the same bearer key, 404 for an unknown id, and the bytes come
// back with the stored content type. This is the only way a Python-generated image reaches the
// browser, so the auth gate is the property worth proving.
const anonArtifactRes = await fetch(`${base}/v1/artifacts/99999999-9999-9999-9999-999999999999`);
assert(anonArtifactRes.status === 401, 'GET /v1/artifacts/:id is auth-gated');
const missingArtifactRes = await fetch(`${base}/v1/artifacts/88888888-8888-8888-8888-888888888888`, {
  headers: { authorization: 'Bearer good-key' },
});
assert(missingArtifactRes.status === 404, 'an unknown artifact id returns 404');
const artifactRes = await fetch(`${base}/v1/artifacts/99999999-9999-9999-9999-999999999999`, {
  headers: { authorization: 'Bearer good-key' },
});
assert(artifactRes.status === 200, 'a known artifact is served to its authenticated user');
assert(artifactRes.headers.get('content-type') === 'image/svg+xml', 'the artifact is served with its stored mime type');
assert(artifactRes.headers.get('content-security-policy') === 'sandbox', 'model-authored bytes are served in a sandboxed origin');
assert(artifactRes.headers.get('x-content-type-options') === 'nosniff', 'the browser is told not to sniff the artifact type');
assert((await artifactRes.text()) === '<svg/>', 'the artifact bytes are returned unchanged');

const noAuthRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
});
assert(noAuthRes.status === 401, 'POST /v1/chat/completions with no auth header returns 401');

const wrongKeyRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-key' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
});
assert(wrongKeyRes.status === 401, 'POST /v1/chat/completions with an unrecognized key returns 401');

// --- Cloudflare Access identity takes priority over, and can substitute for, a Bearer key ---
const accessNoKeyRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': 'valid-access-jwt' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'please echo' }] }),
});
assert(accessNoKeyRes.status === 200, 'a valid Cf-Access-Jwt-Assertion header authenticates with no Bearer key at all');
assert(accessIdentity.calls.includes('valid-access-jwt'), 'the Access header was actually passed to the resolver');

const accessInvalidFallsThroughRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'cf-access-jwt-assertion': 'not-a-real-jwt',
    authorization: 'Bearer good-key',
  },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'please echo' }] }),
});
assert(
  accessInvalidFallsThroughRes.status === 200,
  'an unresolvable Access header falls through to the Bearer key instead of hard-failing',
);

const whoamiNoAuthRes = await fetch(`${base}/v1/whoami`);
assert(whoamiNoAuthRes.status === 401, 'GET /v1/whoami with no auth at all returns 401');

const whoamiKeyRes = await fetch(`${base}/v1/whoami`, { headers: { authorization: 'Bearer good-key' } });
const whoamiKeyBody = await whoamiKeyRes.json();
assert(whoamiKeyRes.status === 200 && whoamiKeyBody.userId === '11111111-1111-1111-1111-111111111111', 'GET /v1/whoami resolves via a Bearer key');
assert(whoamiKeyBody.isAdmin === false, 'GET /v1/whoami reports isAdmin from users.is_admin, not from the admin key');
assert(
  whoamiKeyBody.flagged === false,
  'GET /v1/whoami reports the literal `flagged` flag (the private Urge/Quotes gate), separately from isAdmin',
);

const whoamiAccessRes = await fetch(`${base}/v1/whoami`, { headers: { 'cf-access-jwt-assertion': 'valid-access-jwt' } });
const whoamiAccessBody = await whoamiAccessRes.json();
assert(
  whoamiAccessRes.status === 200 && whoamiAccessBody.userId === '33333333-3333-3333-3333-333333333333',
  'GET /v1/whoami resolves via a Cloudflare Access identity with no key at all',
);

// --- SEQTA routes moved into the School package ---
// The School tab's eighteen routes are the package's now, registered through its registerRoutes.
// Their auth and password-hygiene assertions live in the package's own
// scripts/verify-seqta-routes.mjs, where a fake store can be injected directly instead of being
// wired through HttpServerDeps — the package constructs its own stores, so this fixture can no
// longer reach them.

const badBodyRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({ notMessages: true }),
});
assert(badBodyRes.status === 400, 'POST /v1/chat/completions with a malformed body returns 400');

const notFoundRes = await fetch(`${base}/not/a/real/route`);
assert(notFoundRes.status === 404, 'an unknown route returns 404');

const okRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'please echo' }] }),
});
const okBody = await okRes.json();
assert(okRes.status === 200, 'a correctly authenticated request returns 200');
assert(okBody.object === 'chat.completion' && okBody.choices?.[0]?.message?.content === 'final answer', 'the response is OpenAI chat.completion-shaped with the loop\'s real reply');
assert(
  pool.inserts.length === 0 && true, // no insert expected for the echo tool; presence check only guards against accidental cross-test pollution
  'no unrelated DB writes happened for this request',
);

const streamRes = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'please echo' }], stream: true }),
});
const streamText = await streamRes.text();
assert(streamRes.headers.get('content-type')?.includes('text/event-stream'), 'stream:true gets an SSE content-type');
assert(streamText.includes('"content":"final answer"'), 'the SSE payload carries the final reply');
assert(streamText.trim().endsWith('data: [DONE]'), 'the SSE stream ends with the [DONE] terminator');

// --- Frontend SPA static serving (frontend/dist, built by `npm run build --workspace=@dibbler/frontend`) ---
const rootRes = await fetch(`${base}/`);
const rootBody = await rootRes.text();
assert(rootRes.status === 200, 'GET / serves the built frontend SPA unauthenticated');
assert(rootRes.headers.get('content-type')?.includes('text/html'), 'GET / returns text/html');
assert(rootBody.includes('<div id="root">'), 'GET / serves the SPA shell (index.html)');
const rootCsp = rootRes.headers.get('content-security-policy') ?? '';
assert(rootCsp.includes("script-src 'self'"), 'the SPA carries a CSP that blocks the book iframe\'s scripts');
assert(rootCsp.includes('frame-src') && rootCsp.includes('blob:'), 'the SPA CSP allows the reader\'s blob iframes');

// index.html references its real, content-hashed built assets — fetch whatever it actually
// references rather than hardcoding a filename that changes every build.
const assetPaths = [...new Set(rootBody.match(/\/assets\/[^"']+/g) ?? [])];
assert(assetPaths.length > 0, 'the built index.html references at least one /assets/ file');
for (const assetPath of assetPaths) {
  const assetRes = await fetch(`${base}${assetPath}`);
  const expectedType = assetPath.endsWith('.css')
    ? 'text/css'
    : assetPath.endsWith('.svg')
      ? 'image/svg+xml'
      : 'application/javascript';
  assert(assetRes.status === 200, `GET ${assetPath} returns 200`);
  assert(assetRes.headers.get('content-type')?.includes(expectedType), `GET ${assetPath} has content-type ${expectedType}`);
}

// The PDF worker is emitted as .mjs; serving it as application/octet-stream would make the browser
// reject a module worker under nosniff. Assert the asset route knows the extension when one exists.
const mjsAssets = readdirSync(new URL('../../frontend/dist/assets/', import.meta.url))
  .filter((name) => name.endsWith('.mjs'));
if (mjsAssets.length > 0) {
  const mjsRes = await fetch(`${base}/assets/${mjsAssets[0]}`);
  assert(mjsRes.status === 200, `GET /assets/${mjsAssets[0]} returns 200`);
  assert(
    mjsRes.headers.get('content-type')?.includes('application/javascript'),
    'a .mjs module worker is served as JavaScript, not octet-stream',
  );
}

const missingAssetRes = await fetch(`${base}/assets/does-not-exist.js`);
assert(missingAssetRes.status === 404, 'GET /assets/<missing file> returns 404');

const traversalRes = await fetch(`${base}/assets/..%2f..%2fpackage.json`);
assert(traversalRes.status === 404, 'GET /assets/<path traversal attempt> is rejected, not served');

// --- Admin credentials routes ---

const listNoAuthRes = await fetch(`${base}/v1/admin/credentials`);
assert(listNoAuthRes.status === 401, 'GET /v1/admin/credentials with no auth header returns 401');

const listWrongKeyRes = await fetch(`${base}/v1/admin/credentials`, {
  headers: { authorization: 'Bearer not-the-admin-key' },
});
assert(listWrongKeyRes.status === 401, 'GET /v1/admin/credentials with the wrong key returns 401');

const listOkRes = await fetch(`${base}/v1/admin/credentials`, {
  headers: { authorization: 'Bearer the-admin-key' },
});
const listOkBody = await listOkRes.json();
assert(listOkRes.status === 200, 'GET /v1/admin/credentials with the correct admin key returns 200');
assert(
  listOkBody.credentials.length === CREDENTIAL_NAMES.length && listOkBody.credentials.every((c) => c.configured === false),
  'GET /v1/admin/credentials returns every credential name, none configured yet',
);

const setNoAuthRes = await fetch(`${base}/v1/admin/credentials`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'deepseek_api_key', value: 'sk-new' }),
});
assert(setNoAuthRes.status === 401, 'POST /v1/admin/credentials with no auth header returns 401');
assert(credentials.setCalls.length === 0, 'the unauthenticated POST never reached the credential store');

const setOkRes = await fetch(`${base}/v1/admin/credentials`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ name: 'deepseek_api_key', value: 'sk-new' }),
});
const setOkBody = await setOkRes.json();
assert(setOkRes.status === 200, 'an authenticated POST /v1/admin/credentials returns 200');
assert(setOkBody.status === 'applied', 'the response body reports a live save');
assert(
  credentials.setCalls.length === 1 && credentials.setCalls[0].name === 'deepseek_api_key' && credentials.setCalls[0].value === 'sk-new',
  'the credential store actually recorded the write',
);

await new Promise((resolve) => setTimeout(resolve, 250));
assert(restartCalls.length === 0, 'a credential rotation never restarts the process');

// A name no installed package declares is refused with a message saying which mistake it is, rather
// than stored-and-ignored. This is the half of the registry rule the parser cannot check:
// `parseSetCredentialBody` validates shape only, and the route asks the store whether the name is
// declared (docs/extensions.md §1).
const setUndeclaredRes = await fetch(`${base}/v1/admin/credentials`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ name: 'nobody_declares_this', value: 'x' }),
});
const setUndeclaredBody = await setUndeclaredRes.json();
assert(setUndeclaredRes.status === 400, 'a credential name no installed package declares is refused');
assert(
  typeof setUndeclaredBody.error === 'string' && setUndeclaredBody.error.includes('no installed package declares'),
  'and the message says why, so the operator is not left guessing at a spelling',
);
assert(credentials.setCalls.length === 1, 'and nothing was written for it');

// --- Admin settings routes (connection picker) ---

const settingsNoAuthRes = await fetch(`${base}/v1/admin/settings`);
assert(settingsNoAuthRes.status === 401, 'GET /v1/admin/settings with no auth header returns 401');

const settingsGetRes = await fetch(`${base}/v1/admin/settings`, {
  headers: { authorization: 'Bearer the-admin-key' },
});
const settingsGetBody = await settingsGetRes.json();
assert(settingsGetRes.status === 200, 'GET /v1/admin/settings with the correct admin key returns 200');
assert(
  settingsGetBody.activeProfile === 'deepseek' &&
    settingsGetBody.activeModel === 'deepseek-v4-flash' &&
    JSON.stringify(settingsGetBody.profileNames) === JSON.stringify(['deepseek', 'openrouter']),
  'GET /v1/admin/settings reports the active named connection and lists every known connection',
);
assert(
  Array.isArray(settingsGetBody.visionCapableProfiles) && settingsGetBody.visionCapableProfiles.length === 0,
  'GET /v1/admin/settings reports no vision-capable connections before anything changes',
);
assert(
  Array.isArray(settingsGetBody.connections) && settingsGetBody.connections.length === 2,
  'GET /v1/admin/settings includes the full named-connection rows',
);

const settingsSetNoAuthRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ connectionId: 'conn-openrouter' }),
});
assert(settingsSetNoAuthRes.status === 401, 'POST /v1/admin/settings with no auth header returns 401');
assert(settings.setCalls.length === 0, 'the unauthenticated POST never reached the settings store');

const settingsSetBadNameRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'not-a-real-connection' }),
});
assert(settingsSetBadNameRes.status === 404, 'POST /v1/admin/settings rejects an unknown connection id');

const settingsSetBadModelRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', model: '' }),
});
assert(settingsSetBadModelRes.status === 400, 'POST /v1/admin/settings rejects an empty-string model');

const settingsSetOkRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', model: 'anthropic/claude-4' }),
});
const settingsSetOkBody = await settingsSetOkRes.json();
assert(settingsSetOkRes.status === 200, 'an authenticated POST /v1/admin/settings with a known connection and model returns 200');
assert(settingsSetOkBody.status === 'saved', 'the response body reports a live save, not a restart');
assert(settings.setCalls.length === 0, 'chat-default changes no longer write the retired active_llm_profile settings');
assert(
  llmConnectionRows.find((row) => row.id === 'conn-openrouter')?.model === 'anthropic/claude-4',
  'the active connection row itself now carries the chosen model',
);

assert(restartCalls.length === 0, 'a chat-default save never restarts the process');

const settingsGetAfterSaveRes = await fetch(`${base}/v1/admin/settings`, {
  headers: { authorization: 'Bearer the-admin-key' },
});
const settingsGetAfterSaveBody = await settingsGetAfterSaveRes.json();
assert(
  settingsGetAfterSaveBody.activeProfile === 'openrouter' && settingsGetAfterSaveBody.activeModel === 'anthropic/claude-4',
  'GET /v1/admin/settings reflects the newly saved active connection AND model immediately',
);

// A connection switch with no model in the body leaves that connection's stored model alone.
const settingsSetProfileOnlyRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-deepseek' }),
});
assert(settingsSetProfileOnlyRes.status === 200, 'switching connection alone (no model) still succeeds');
const settingsGetAfterProfileOnly = await (
  await fetch(`${base}/v1/admin/settings`, { headers: { authorization: 'Bearer the-admin-key' } })
).json();
assert(
  settingsGetAfterProfileOnly.activeProfile === 'deepseek' && settingsGetAfterProfileOnly.activeModel === 'deepseek-v4-flash',
  'omitting model leaves the connection model untouched',
);

// --- Admin settings: supportsVision toggle (Stage 5 — vision) ---

const settingsSetVisionOnRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', model: 'anthropic/claude-4', supportsVision: true }),
});
assert(settingsSetVisionOnRes.status === 200, 'marking a connection vision-capable succeeds');

const settingsGetAfterVisionOnBody = await (
  await fetch(`${base}/v1/admin/settings`, { headers: { authorization: 'Bearer the-admin-key' } })
).json();
assert(
  JSON.stringify(settingsGetAfterVisionOnBody.visionCapableProfiles) === JSON.stringify(['openrouter']),
  'GET /v1/admin/settings reflects the newly marked vision-capable connection',
);

// Omitting supportsVision on a later save of the SAME connection leaves its flag untouched.
const settingsResaveNoVisionFieldRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', model: 'anthropic/claude-4' }),
});
assert(settingsResaveNoVisionFieldRes.status === 200, 'resaving the same connection without supportsVision still succeeds');
const settingsGetAfterResaveBody = await (
  await fetch(`${base}/v1/admin/settings`, { headers: { authorization: 'Bearer the-admin-key' } })
).json();
assert(
  JSON.stringify(settingsGetAfterResaveBody.visionCapableProfiles) === JSON.stringify(['openrouter']),
  'omitting supportsVision on a save leaves the previously stored flag untouched',
);

// Explicitly turning it back off clears the row's own flag.
const settingsSetVisionOffRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', model: 'anthropic/claude-4', supportsVision: false }),
});
assert(settingsSetVisionOffRes.status === 200, 'unmarking a connection as vision-capable succeeds');
const settingsGetAfterVisionOffBody = await (
  await fetch(`${base}/v1/admin/settings`, { headers: { authorization: 'Bearer the-admin-key' } })
).json();
assert(
  settingsGetAfterVisionOffBody.visionCapableProfiles.length === 0,
  'explicitly setting supportsVision: false clears the connection flag',
);

const settingsSetBadVisionRes = await fetch(`${base}/v1/admin/settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ connectionId: 'conn-openrouter', supportsVision: 'yes' }),
});
assert(settingsSetBadVisionRes.status === 400, 'POST /v1/admin/settings rejects a non-boolean supportsVision');

// --- admin connection registry routes ---
{
  const listRes = await fetch(`${base}/v1/admin/connections`, { headers: { authorization: 'Bearer the-admin-key' } });
  const listBody = await listRes.json();
  assert(listRes.status === 200 && listBody.connections.length === 2, 'GET /v1/admin/connections lists the named rows');

  const badCreateRes = await fetch(`${base}/v1/admin/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'missing everything else' }),
  });
  assert(badCreateRes.status === 400, 'POST /v1/admin/connections rejects a malformed body');

  const createRes = await fetch(`${base}/v1/admin/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'third', kind: 'openrouter', model: 'google/gemini-3.5-flash-lite' }),
  });
  const created = await createRes.json();
  assert(createRes.status === 201 && created.name === 'third', 'POST /v1/admin/connections creates a shared-credential row');

  const deleteActiveRes = await fetch(`${base}/v1/admin/connections/conn-openrouter`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(deleteActiveRes.status === 409, 'DELETE /v1/admin/connections refuses the active row');

  const deleteRes = await fetch(`${base}/v1/admin/connections/${created.id}`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(deleteRes.status === 200, 'DELETE /v1/admin/connections removes an inactive row');

  const visionSettingsRes = await fetch(`${base}/v1/admin/vision-settings`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  const visionSettings = await visionSettingsRes.json();
  assert(visionSettingsRes.status === 200 && visionSettings.models.length === 2, 'GET /v1/admin/vision-settings lists the live connections as pickers');
  assert(
    visionSettings.models.every((option) => option.connectionId.startsWith('conn-vision-')),
    'the pickers name vision connections, not chat connections',
  );

  // --- Admin vision-connections: the reader family's own CRUD ---
  const visionListRes = await fetch(`${base}/v1/admin/vision-connections`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  const visionList = await visionListRes.json();
  assert(visionListRes.status === 200 && visionList.connections.length === 2, 'GET /v1/admin/vision-connections lists the registry');

  const visionCreateRes = await fetch(`${base}/v1/admin/vision-connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'Reader (Carbon)', kind: 'opencode', model: 'gemini-4-carbon' }),
  });
  const visionCreated = await visionCreateRes.json();
  assert(visionCreateRes.status === 201 && visionCreated.kind === 'opencode', 'POST /v1/admin/vision-connections creates a pay-as-you-go row');

  const visionBadKindRes = await fetch(`${base}/v1/admin/vision-connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'Reader (Claude)', kind: 'anthropic', model: 'claude-opus-5' }),
  });
  assert(visionBadKindRes.status === 400, 'POST /v1/admin/vision-connections refuses a kind this family does not serve');

  const visionActivateRes = await fetch(`${base}/v1/admin/vision-connections/conn-vision-argon/activate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: '{}',
  });
  assert(visionActivateRes.status === 200, 'POST /v1/admin/vision-connections/:id/activate succeeds');
  assert(
    (await settings.get('vision_model_id')) === 'conn-vision-argon:gemini-4-argon',
    'activating a vision row also points the Vision page at it',
  );

  const visionDeleteActiveRes = await fetch(`${base}/v1/admin/vision-connections/conn-vision-argon`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(visionDeleteActiveRes.status === 409, 'DELETE /v1/admin/vision-connections refuses the active row');

  const visionDeleteRes = await fetch(`${base}/v1/admin/vision-connections/${visionCreated.id}`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(visionDeleteRes.status === 200, 'DELETE /v1/admin/vision-connections removes an inactive row');
}

// The settings tests above deliberately changed the active connection's model. Restore the
// fixture's static model so the catalog/per-chat-override tests below describe a non-active
// connection's own config rather than that saved choice.
llmConnectionRows.find((row) => row.name === 'openrouter').model = 'google/gemini-3.5-flash-lite';
for (const row of llmConnectionRows) row.isActive = row.name === 'deepseek';

// --- Admin calendar-settings route (docs/principles.md §13) ---

const calNoAuthRes = await fetch(`${base}/v1/admin/calendar-settings`);
assert(calNoAuthRes.status === 401, 'GET /v1/admin/calendar-settings with no auth header returns 401');

const calSetNoAuthRes = await fetch(`${base}/v1/admin/calendar-settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ owner_user_id: 'nope' }),
});
assert(calSetNoAuthRes.status === 401, 'POST /v1/admin/calendar-settings with no auth header returns 401');

const calSetEmptyRes = await fetch(`${base}/v1/admin/calendar-settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({}),
});
assert(calSetEmptyRes.status === 400, 'POST /v1/admin/calendar-settings with neither field given returns 400');

const calSetOkRes = await fetch(`${base}/v1/admin/calendar-settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ owner_user_id: '55555555-5555-5555-5555-555555555555', mask_work_calendar: true }),
});
const calSetOkBody = await calSetOkRes.json();
assert(calSetOkRes.status === 200 && calSetOkBody.status === 'applied', 'an authenticated POST /v1/admin/calendar-settings returns 200/applied');
assert(
  settings.setCalls.some((c) => c.key === 'calendar_owner_user_id' && c.value === '55555555-5555-5555-5555-555555555555') &&
    settings.setCalls.some((c) => c.key === 'mask_work_calendar' && c.value === 'true'),
  'the settings store recorded both the owner and mask writes',
);

const calGetAfterSaveRes = await fetch(`${base}/v1/admin/calendar-settings`, {
  headers: { authorization: 'Bearer the-admin-key' },
});
const calGetAfterSaveBody = await calGetAfterSaveRes.json();
assert(
  calGetAfterSaveBody.ownerUserId === '55555555-5555-5555-5555-555555555555' && calGetAfterSaveBody.maskWorkCalendar === true,
  'GET /v1/admin/calendar-settings reflects the newly saved values, even before the restart completes',
);

await new Promise((resolve) => setTimeout(resolve, 250));
assert(restartCalls.length === 0, 'a calendar settings save never restarts the process');

// --- Admin google-calendar routes: settings, then the OAuth auth-url/callback dance ---

const gcalSettingsNoAuthRes = await fetch(`${base}/v1/admin/google-calendar-settings`);
assert(gcalSettingsNoAuthRes.status === 401, 'GET /v1/admin/google-calendar-settings with no auth header returns 401');

const gcalSetOkRes = await fetch(`${base}/v1/admin/google-calendar-settings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ client_id: 'test-client-id.apps.googleusercontent.com' }),
});
const gcalSetOkBody = await gcalSetOkRes.json();
assert(gcalSetOkRes.status === 200 && gcalSetOkBody.status === 'applied', 'an authenticated POST /v1/admin/google-calendar-settings returns 200/applied');
assert(
  settings.setCalls.some((c) => c.key === 'google_calendar_client_id' && c.value === 'test-client-id.apps.googleusercontent.com'),
  'the settings store recorded the client id write',
);
await new Promise((resolve) => setTimeout(resolve, 250));
assert(restartCalls.length === 0, 'a google-calendar settings save never restarts the process');

// The client secret is a real secret (principles.md §12) — set through the generic credentials
// route, same as any other provider_credentials entry, not a google-calendar-specific field.
const gcalSecretRes = await fetch(`${base}/v1/admin/credentials`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
  body: JSON.stringify({ name: 'google_calendar_client_secret', value: 'test-client-secret' }),
});
assert(gcalSecretRes.status === 200, 'setting google_calendar_client_secret via the generic credentials route succeeds');
await new Promise((resolve) => setTimeout(resolve, 250));
assert(restartCalls.length === 0, 'a client secret write never restarts the process');

// --- Admin settings/models route (the model dropdown within a chosen connection) ---

const modelsNoAuthRes = await fetch(`${base}/v1/admin/settings/models?profile=openrouter`);
assert(modelsNoAuthRes.status === 401, 'GET /v1/admin/settings/models with no auth header returns 401');

const modelsUnknownProfileRes = await fetch(`${base}/v1/admin/settings/models?profile=not-a-real-profile`, {
  headers: { authorization: 'Bearer the-admin-key' },
});
assert(modelsUnknownProfileRes.status === 404, 'GET /v1/admin/settings/models for an unknown profile returns 404');

// This mock has to coexist with the test's own outer fetch() calls to the local test server —
// both go through the same globalThis.fetch in this single process — so it only fakes the one
// URL it cares about and delegates everything else (including the loopback call below) to the
// real fetch.
const originalFetch = globalThis.fetch;
const calledUrls = [];
globalThis.fetch = async (url, init) => {
  if (url !== 'https://example.invalid/openrouter/models' && url !== 'https://example.invalid/draft/models') {
    return originalFetch(url, init);
  }
  calledUrls.push(url);
  return {
    ok: true,
    json: async () => ({
      data: url === 'https://example.invalid/draft/models'
        ? [{ id: 'draft-model-a' }, { id: 'draft-model-b' }]
        : [
            { id: 'google/gemini-3.5-flash-lite', pricing: { prompt: '0.0000001', completion: '0.0000004' } },
            { id: 'anthropic/claude-4' },
          ],
    }),
    text: async () => '',
  };
};
try {
  const modelsOkRes = await fetch(`${base}/v1/admin/settings/models?profile=openrouter`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  const modelsOkBody = await modelsOkRes.json();
  assert(
    calledUrls.length === 1,
    "the models route queried the requested profile's own baseUrl (openrouter), not the currently active one (deepseek)",
  );
  assert(modelsOkRes.status === 200, 'GET /v1/admin/settings/models for a known profile returns 200');
  assert(
    modelsOkBody.models.length === 2 && modelsOkBody.models.some((m) => m.id === 'anthropic/claude-4'),
    'the response carries the live model catalog fetched from that connection',
  );
  assert(
    modelsOkBody.defaultModel === 'google/gemini-3.5-flash-lite',
    "defaultModel is the profile's own static config model, not any override",
  );
  const priced = modelsOkBody.models.find((m) => m.id === 'google/gemini-3.5-flash-lite');
  assert(
    priced?.pricing?.prompt === '0.0000001' && priced?.pricing?.completion === '0.0000004',
    "a model with a pricing field (OpenRouter's own extension) carries it through to the response",
  );
  const unpriced = modelsOkBody.models.find((m) => m.id === 'anthropic/claude-4');
  assert(unpriced?.pricing === undefined, 'a model with no pricing field (e.g. DeepSeek-shaped entries) is left without one, not a fabricated default');

  // A not-yet-saved draft has no row to look up; the route accepts its kind/baseUrl/key directly.
  const draftBadRes = await fetch(`${base}/v1/admin/connections/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ kind: 'not-a-kind' }),
  });
  assert(draftBadRes.status === 400, 'POST /v1/admin/connections/catalog rejects an unknown kind');

  const draftRes = await fetch(`${base}/v1/admin/connections/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ kind: 'openai-compatible', baseUrl: 'https://example.invalid/draft', apiKey: 'draft-key' }),
  });
  const draftBody = await draftRes.json();
  assert(draftRes.status === 200, 'POST /v1/admin/connections/catalog lists an unsaved draft\'s models');
  assert(
    draftBody.models.length === 2 && draftBody.models.some((model) => model.id === 'draft-model-b'),
    'the draft catalog carries the provider ids back to the New form',
  );
  assert(
    calledUrls.includes('https://example.invalid/draft/models'),
    'the draft route queried the baseUrl supplied by the form, not a saved row',
  );
} finally {
  globalThis.fetch = originalFetch;
}

const modelsAccessRes = await fetch(`${base}/v1/admin/settings/models?profile=openrouter`, {
  headers: { 'cf-access-jwt-assertion': 'not-a-real-jwt' },
});
assert(
  modelsAccessRes.status === 401,
  'GET /v1/admin/settings/models is gated by the same isAdminAuthorized check (an unresolvable Access header still 401s)',
);

// A valid Cloudflare Access identity that resolves to an admin authorizes admin routes with no
// admin key at all. Access is the authentication gate; users.is_admin is the authorization answer
// on top of it (httpUtils.ts's isAdminAuthorized wires the member check in through adminGate.ts).
const accessAdminRes = await fetch(`${base}/v1/admin/settings`, {
  headers: { 'cf-access-jwt-assertion': 'valid-access-jwt' },
});
assert(accessAdminRes.status === 200, 'GET /v1/admin/settings with an Access identity that resolves to an admin returns 200');

// The same verified identity, resolving to a member who is NOT an admin, must be refused. Before
// 0097 any resolvable Access identity was admin, which made every household member a deployment
// administrator by accident.
const accessNonAdminRes = await fetch(`${base}/v1/admin/settings`, {
  headers: { 'cf-access-jwt-assertion': 'non-admin-access-jwt' },
});
assert(
  accessNonAdminRes.status === 401,
  'GET /v1/admin/settings with a valid Access identity that is not an admin returns 401',
);

const accessAdminWrongJwtRes = await fetch(`${base}/v1/admin/settings`, {
  headers: { 'cf-access-jwt-assertion': 'not-a-real-jwt' },
});
assert(
  accessAdminWrongJwtRes.status === 401,
  'GET /v1/admin/settings with an unresolvable Access header and no admin key still returns 401',
);

// Every browser request behind Access carries Cf-Access-Jwt-Assertion, so the static break-glass
// key must still be checked when that header resolves to a member who is not an admin — that is
// precisely the state it exists to repair. (Before this, the Access branch returned early and the
// operator was told their key was invalid.)
const nonAdminWithKeyRes = await fetch(`${base}/v1/admin/settings`, {
  headers: {
    'cf-access-jwt-assertion': 'non-admin-access-jwt',
    authorization: 'Bearer the-admin-key',
  },
});
assert(
  nonAdminWithKeyRes.status === 200,
  'a non-admin Access identity alongside the static admin key is authorized — the key is break-glass',
);

const nonAdminWrongKeyRes = await fetch(`${base}/v1/admin/settings`, {
  headers: {
    'cf-access-jwt-assertion': 'non-admin-access-jwt',
    authorization: 'Bearer not-the-admin-key',
  },
});
assert(
  nonAdminWrongKeyRes.status === 401,
  'a non-admin Access identity with a wrong admin key is still refused',
);

// --- Chat/folder CRUD routes ---
for (const [method, path] of [
  ['GET', '/v1/chats'],
  ['POST', '/v1/chats'],
  ['GET', '/v1/chats/whatever'],
  ['POST', '/v1/chats/whatever'],
  ['DELETE', '/v1/chats/whatever'],
  ['GET', '/v1/folders'],
  ['POST', '/v1/folders'],
]) {
  const res = await fetch(`${base}${path}`, { method });
  assert(res.status === 401, `${method} ${path} with no auth returns 401`);
}

const auth = { authorization: 'Bearer good-key' };
const createChatRes = await fetch(`${base}/v1/chats`, {
  method: 'POST',
  headers: { ...auth, 'content-type': 'application/json' },
  body: JSON.stringify({ title: 'Weekend trip' }),
});
const createdChat = await createChatRes.json();
assert(createChatRes.status === 201 && createdChat.title === 'Weekend trip', 'POST /v1/chats creates a session with the given title');

const listChatsRes = await fetch(`${base}/v1/chats`, { headers: auth });
const listChatsBody = await listChatsRes.json();
assert(
  listChatsRes.status === 200 && listChatsBody.chats.some((c) => c.chatId === createdChat.chatId),
  'GET /v1/chats lists the newly created chat',
);

const getChatRes = await fetch(`${base}/v1/chats/${createdChat.chatId}`, { headers: auth });
const getChatBody = await getChatRes.json();
assert(
  getChatRes.status === 200 && getChatBody.session.chatId === createdChat.chatId && Array.isArray(getChatBody.messages),
  'GET /v1/chats/:id returns the session and its (empty) message list',
);

const updateChatRes = await fetch(`${base}/v1/chats/${createdChat.chatId}`, {
  method: 'POST',
  headers: { ...auth, 'content-type': 'application/json' },
  body: JSON.stringify({ params: { system: 'Be terse.' }, tool_names: [] }),
});
const updateChatBody = await updateChatRes.json();
assert(
  updateChatRes.status === 200 && updateChatBody.params.system === 'Be terse.' && Array.isArray(updateChatBody.toolNames),
  'POST /v1/chats/:id updates params and tool_names',
);

const missingChatRes = await fetch(`${base}/v1/chats/does-not-exist`, { headers: auth });
assert(missingChatRes.status === 404, 'GET /v1/chats/:id for an unknown id returns 404');

const createFolderRes = await fetch(`${base}/v1/folders`, {
  method: 'POST',
  headers: { ...auth, 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Travel' }),
});
const createdFolder = await createFolderRes.json();
assert(createFolderRes.status === 201 && createdFolder.name === 'Travel', 'POST /v1/folders creates a folder');

const listFoldersRes = await fetch(`${base}/v1/folders`, { headers: auth });
const listFoldersBody = await listFoldersRes.json();
assert(
  listFoldersRes.status === 200 && listFoldersBody.folders.some((f) => f.folderId === createdFolder.folderId),
  'GET /v1/folders lists the newly created folder',
);

const deleteChatRes = await fetch(`${base}/v1/chats/${createdChat.chatId}`, { method: 'DELETE', headers: auth });
const deleteChatBody = await deleteChatRes.json();
assert(deleteChatRes.status === 200 && deleteChatBody.deleted === true, 'DELETE /v1/chats/:id deletes the chat');

const getDeletedChatRes = await fetch(`${base}/v1/chats/${createdChat.chatId}`, { headers: auth });
assert(getDeletedChatRes.status === 404, 'a deleted chat 404s afterward');

server.close();

// --- Part 4: dynamic model catalog + per-request model override ---
{
  const capturedOptions = [];
  const dynamicLlm = {
    name: 'fake-with-catalog',
    async complete(_messages, _tools, options) {
      capturedOptions.push(options);
      return { message: { role: 'assistant', content: 'ok' }, toolCalls: [] };
    },
    async listModels() {
      return [{ id: 'vendor/model-a' }, { id: 'vendor/model-b' }];
    },
  };
  const db2 = createPostgresClient(createFakePool());
  const apiKeys2 = createApiKeyStore('good-key-2:22222222-2222-2222-2222-222222222222');
  const server2 = startHttpServer({
    routes: composeRoutes(),
    llm: dynamicLlm,
    db: db2,
    tools: createToolRegistry([]),
    apiKeys: apiKeys2,
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: createFakeChatSessionStore(),
    adminApiKey: 'unused-in-this-part',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server2.once('listening', resolve));
  const base2 = `http://127.0.0.1:${server2.address().port}`;

  const modelsRes2 = await fetch(`${base2}/v1/models`);
  const modelsBody2 = await modelsRes2.json();
  assert(
    modelsBody2.data.length === 2 && modelsBody2.data.some((m) => m.id === 'vendor/model-a'),
    'GET /v1/models returns the live catalog when the provider exposes listModels',
  );

  const withModelRes = await fetch(`${base2}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer good-key-2' },
    body: JSON.stringify({ model: 'vendor/model-a', messages: [{ role: 'user', content: 'hi' }] }),
  });
  const withModelBody = await withModelRes.json();
  assert(
    capturedOptions[0]?.model === 'vendor/model-a',
    'a request-specified model is passed through to llm.complete() as options.model',
  );
  assert(
    withModelBody.model === 'vendor/model-a',
    'the response echoes back the request-specified model, not the fixed modelName',
  );

  const withoutModelRes = await fetch(`${base2}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer good-key-2' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  const withoutModelBody = await withoutModelRes.json();
  assert(
    capturedOptions[1]?.model === undefined,
    'omitting model in the request leaves options.model unset so the provider default applies',
  );
  assert(
    withoutModelBody.model === 'dibbler',
    'the response falls back to the fixed modelName label when no model was requested',
  );

  server2.close();
}

// --- Part 5: chat_id ties a turn to a persisted session — its params/tools apply, exchange is stored ---
{
  const capturedCalls = [];
  const capturingLlm = {
    name: 'capturing',
    async complete(messages, toolDefs) {
      capturedCalls.push({ messages, toolDefs });
      return { message: { role: 'assistant', content: 'terse reply' }, toolCalls: [] };
    },
  };
  const db3 = createPostgresClient(createFakePool());
  const apiKeys3 = createApiKeyStore('good-key-3:33333333-3333-3333-3333-333333333333');
  const chats3 = createFakeChatSessionStore();
  const tools3 = createToolRegistry([echoTool]);
  const server3 = startHttpServer({
    routes: composeRoutes(),
    llm: capturingLlm,
    db: db3,
    tools: tools3,
    apiKeys: apiKeys3,
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: chats3,
    adminApiKey: 'unused-in-this-part',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server3.once('listening', resolve));
  const base3 = `http://127.0.0.1:${server3.address().port}`;
  const userId3 = '33333333-3333-3333-3333-333333333333';

  const chat = await chats3.createChat(userId3, {});
  await chats3.updateChat(userId3, chat.chatId, {
    params: { system: 'Be terse.', temperature: 0.3 },
    toolNames: [], // no tools allowed in this chat
  });

  const missingChatIdRes = await fetch(`${base3}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer good-key-3' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hello there' }], chat_id: 'no-such-chat' }),
  });
  assert(missingChatIdRes.status === 404, 'chat_id pointing at an unknown/inaccessible chat returns 404');

  const chatRes = await fetch(`${base3}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer good-key-3' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hello there' }], chat_id: chat.chatId }),
  });
  assert(chatRes.status === 200, 'a request with a valid chat_id succeeds');

  const call = capturedCalls[0];
  assert(
    call.messages[0].role === 'system' &&
      call.messages[0].content.startsWith('Today is') &&
      call.messages[0].content.endsWith('Be terse.'),
    "a current-date line is prepended ahead of the chat's own system prompt param, joined by a blank line",
  );
  assert(call.toolDefs.length === 0, "the chat's empty tool_names allow-list actually restricts what the model is offered (echo_tool exists but isn't sent)");

  const detail = await chats3.getChat(userId3, chat.chatId);
  assert(detail.messages.length === 2, 'both the user message and the reply were persisted');
  assert(
    detail.messages[0].role === 'user' && detail.messages[0].content === 'hello there' && detail.messages[1].content === 'terse reply',
    'persisted messages have the right role/content and order',
  );
  assert(detail.session.title === 'hello there', "an untitled chat's first exchange auto-titles it from the user's message");

  const withoutChatIdRes = await fetch(`${base3}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer good-key-3' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'no session here' }] }),
  });
  assert(withoutChatIdRes.status === 200, 'a request with no chat_id still works (Open WebUI-style stateless traffic)');
  const detailAfter = await chats3.getChat(userId3, chat.chatId);
  assert(detailAfter.messages.length === 2, 'a stateless request (no chat_id) does not touch any persisted session');

  // index 1 is generateChatTitle's own llm.complete() call, fired by the previous request's
  // first-exchange auto-titling (chat.chatId's session was still untitled) — the stateless
  // request's own turn is the one after that.
  const statelessCall = capturedCalls[2];
  assert(
    statelessCall.messages[0].role === 'system' && statelessCall.messages[0].content.startsWith('Today is'),
    'the date-context line is prepended even for a request with no chat_id and no custom system prompt at all',
  );

  // --- Message delete/truncate routes, and edit/rerun's dedup logic ---
  const auth3 = { authorization: 'Bearer good-key-3' };
  const chat2 = await chats3.createChat(userId3, {});
  await chats3.appendMessages(userId3, chat2.chatId, [
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: 'first answer' },
  ]);
  const seeded = await chats3.getChat(userId3, chat2.chatId);
  const [seededUser, seededAssistant] = seeded.messages;

  const deleteMsgNoAuthRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${seededAssistant.messageId}`, {
    method: 'DELETE',
  });
  assert(deleteMsgNoAuthRes.status === 401, 'DELETE /v1/chats/:id/messages/:messageId with no auth returns 401');

  const deleteMsgUnknownRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/no-such-id`, {
    method: 'DELETE',
    headers: auth3,
  });
  assert(deleteMsgUnknownRes.status === 404, 'DELETE for an unknown message id returns 404');

  const deleteMsgOkRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${seededAssistant.messageId}`, {
    method: 'DELETE',
    headers: auth3,
  });
  const deleteMsgOkBody = await deleteMsgOkRes.json();
  assert(
    deleteMsgOkRes.status === 200 && deleteMsgOkBody.deleted === true,
    'DELETE /v1/chats/:id/messages/:messageId removes the message and returns 200',
  );
  const afterDeleteMsg = await chats3.getChat(userId3, chat2.chatId);
  assert(
    afterDeleteMsg.messages.length === 1 && afterDeleteMsg.messages[0].messageId === seededUser.messageId,
    'exactly the targeted message is gone, the rest of the chat is untouched',
  );

  // Re-seed a second exchange to prove truncate removes everything chronologically after the
  // target, not just the target itself.
  await chats3.appendMessages(userId3, chat2.chatId, [{ role: 'assistant', content: 'first answer again' }]);
  await chats3.appendMessages(userId3, chat2.chatId, [
    { role: 'user', content: 'second question' },
    { role: 'assistant', content: 'second answer' },
  ]);
  const seeded2 = await chats3.getChat(userId3, chat2.chatId);
  const [u1, a1, u2] = seeded2.messages;

  const truncateNoAuthRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${u2.messageId}/truncate`, { method: 'POST' });
  assert(truncateNoAuthRes.status === 401, 'POST .../truncate with no auth returns 401');

  const truncateUnknownRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/no-such-id/truncate`, {
    method: 'POST',
    headers: auth3,
  });
  assert(truncateUnknownRes.status === 404, 'POST .../truncate for an unknown message id returns 404');

  const truncateOkRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${u2.messageId}/truncate`, {
    method: 'POST',
    headers: auth3,
  });
  const truncateOkBody = await truncateOkRes.json();
  assert(
    truncateOkRes.status === 200 && truncateOkBody.truncated === true,
    'POST .../truncate removes the message and everything after it, returns 200',
  );
  const afterTruncate = await chats3.getChat(userId3, chat2.chatId);
  assert(
    afterTruncate.messages.length === 2 &&
      afterTruncate.messages[0].messageId === u1.messageId &&
      afterTruncate.messages[1].messageId === a1.messageId,
    'truncating from the second question removes it and its answer, leaving only the first exchange',
  );

  // "rerun": truncate the last assistant reply, then resend the identical (now-shorter) history —
  // must NOT duplicate the user message that's already persisted.
  const rerunTruncateRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${a1.messageId}/truncate`, {
    method: 'POST',
    headers: auth3,
  });
  assert(rerunTruncateRes.status === 200, 'truncating the assistant reply to rerun it succeeds');
  const rerunHistory = await chats3.getChat(userId3, chat2.chatId);
  assert(rerunHistory.messages.length === 1, 'only the user message remains after truncating the reply being rerun');

  const rerunRes = await fetch(`${base3}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...auth3, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'first question' }], chat_id: chat2.chatId }),
  });
  assert(rerunRes.status === 200, 'the rerun-style resend succeeds');
  const afterRerun = await chats3.getChat(userId3, chat2.chatId);
  assert(
    afterRerun.messages.length === 2 && afterRerun.messages[0].content === 'first question' && afterRerun.messages[1].role === 'assistant',
    'a rerun resend (same message count as already persisted) appends only the new assistant reply, not a duplicate user message',
  );

  // "edit": truncate from the message being edited, then resend with new content plus one more
  // message than what's now persisted — a genuinely new turn, so both rows insert.
  const editTruncateRes = await fetch(`${base3}/v1/chats/${chat2.chatId}/messages/${afterRerun.messages[0].messageId}/truncate`, {
    method: 'POST',
    headers: auth3,
  });
  assert(editTruncateRes.status === 200, 'truncating from the message being edited succeeds');
  const editHistory = await chats3.getChat(userId3, chat2.chatId);
  assert(editHistory.messages.length === 0, 'truncating from the very first message empties the chat');

  const editRes = await fetch(`${base3}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...auth3, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'first question, edited' }], chat_id: chat2.chatId }),
  });
  assert(editRes.status === 200, 'the edit-style resend succeeds');
  const afterEdit = await chats3.getChat(userId3, chat2.chatId);
  assert(
    afterEdit.messages.length === 2 && afterEdit.messages[0].content === 'first question, edited' && afterEdit.messages[1].role === 'assistant',
    'an edit resend (one more message than already persisted) appends both the edited user message and the new reply',
  );

  // --- A chat's own profile override swaps in a throwaway provider for that turn, no restart ---
  const originalFetch3 = globalThis.fetch;
  const capturedProfileCalls = [];
  globalThis.fetch = async (url, init) => {
    if (url !== 'https://example.invalid/openrouter/chat/completions') return originalFetch3(url, init);
    capturedProfileCalls.push({ url, authorization: init.headers.authorization });
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { role: 'assistant', content: 'from openrouter' } }] }),
      text: async () => '',
    };
  };
  try {
    const profileChat = await chats3.createChat(userId3, {});
    // title set away from the default so the auto-titling call (also routed through turnLlm) doesn't
    // fire and muddy capturedProfileCalls — that behavior is already covered in Part 5 above.
    await chats3.updateChat(userId3, profileChat.chatId, { params: { profile: 'openrouter' }, title: 'Already named' });

    const profileRes = await fetch(`${base3}/v1/chat/completions`, {
      method: 'POST',
      headers: { ...auth3, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'which connection is this' }], chat_id: profileChat.chatId }),
    });
    const profileBody = await profileRes.json();
    assert(profileRes.status === 200, "a chat_id whose params name a valid profile still succeeds");
    assert(
      capturedProfileCalls.length === 1 && capturedProfileCalls[0].authorization === 'Bearer sk-test-openrouter',
      "the turn was routed through the chat's overridden profile (openrouter), not the boot-time llm",
    );
    assert(
      profileBody.choices[0].message.content === 'from openrouter',
      "the reply came back from the overridden connection's own response",
    );
    assert(
      profileBody.model === 'google/gemini-3.5-flash-lite',
      "the echoed model falls back to the overridden profile's own default model, not the boot-time modelName",
    );

    const capturedCallsBefore = capturedCalls.length;
    const unknownProfileChat = await chats3.createChat(userId3, {});
    await chats3.updateChat(userId3, unknownProfileChat.chatId, {
      params: { profile: 'not-a-real-profile' },
      title: 'Already named',
    });
    const unknownProfileRes = await fetch(`${base3}/v1/chat/completions`, {
      method: 'POST',
      headers: { ...auth3, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], chat_id: unknownProfileChat.chatId }),
    });
    assert(unknownProfileRes.status === 200, 'a chat_id naming an unknown profile still succeeds (falls back, does not fail the turn)');
    assert(
      capturedCalls.length === capturedCallsBefore + 1 && capturedProfileCalls.length === 1,
      'an unknown profile override falls back to the boot-time llm rather than throwing or hitting any provider',
    );
  } finally {
    globalThis.fetch = originalFetch3;
  }

  server3.close();
}

// --- Part 6: Canvas — a tool call's focusHint persists as chat_sessions.canvas_note_id ---
{
  const focusingLlm = {
    name: 'focusing',
    calls: 0,
    async complete() {
      this.calls += 1;
      if (this.calls === 1) {
        return { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'c1', name: 'touch_note', arguments: {} }] };
      }
      return { message: { role: 'assistant', content: 'noted' }, toolCalls: [] };
    },
  };
  const focusingTool = {
    definition: { name: 'touch_note', description: 'test', parameters: { type: 'object', properties: {} } },
    handler: async () => ({ noteId: 'note-canvas-1' }),
    focusHint: (result) => result.noteId ?? null,
  };
  const db5 = createPostgresClient(createFakePool());
  const apiKeys5 = createApiKeyStore('good-key-5:55555555-5555-5555-5555-555555555555');
  const chats5 = createFakeChatSessionStore();
  const userId5 = '55555555-5555-5555-5555-555555555555';
  const server5 = startHttpServer({
    routes: composeRoutes(),
    llm: focusingLlm,
    db: db5,
    tools: createToolRegistry([focusingTool]),
    apiKeys: apiKeys5,
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: chats5,
    adminApiKey: 'unused-in-this-part',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server5.once('listening', resolve));
  const base5 = `http://127.0.0.1:${server5.address().port}`;
  const auth5 = { authorization: 'Bearer good-key-5' };

  const chat5 = await chats5.createChat(userId5, {});
  assert(chat5.canvasNoteId === null, 'a fresh chat starts with no canvas focus');

  const focusRes = await fetch(`${base5}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...auth5, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'draft me a note' }], chat_id: chat5.chatId }),
  });
  const focusBody = await focusRes.json();
  assert(focusRes.status === 200, 'a turn whose tool call declares a focusHint still succeeds');
  assert(
    Object.keys(focusBody).sort().join(',') === 'choices,created,id,model,object'.split(',').sort().join(','),
    'the OpenAI-shaped completion response carries no leaked canvas/focus field — Canvas is plumbed via chat_sessions, not this endpoint',
  );
  const afterFocus = await chats5.getChat(userId5, chat5.chatId);
  assert(afterFocus.session.canvasNoteId === 'note-canvas-1', "the turn's focusHint persisted as the chat's canvas_note_id");

  // A subsequent turn that doesn't call any focus-hinting tool must leave the existing focus alone.
  const noFocusRes = await fetch(`${base5}/v1/chat/completions`, {
    method: 'POST',
    headers: { ...auth5, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'thanks' }], chat_id: chat5.chatId }),
  });
  assert(noFocusRes.status === 200, 'a follow-up turn succeeds');
  const afterNoFocus = await chats5.getChat(userId5, chat5.chatId);
  assert(
    afterNoFocus.session.canvasNoteId === 'note-canvas-1',
    "a turn that doesn't touch any note leaves the chat's existing canvas focus untouched",
  );

  // The manual close path: POST /v1/chats/:id with canvas_note_id: null clears it.
  const closeRes = await fetch(`${base5}/v1/chats/${chat5.chatId}`, {
    method: 'POST',
    headers: { ...auth5, 'content-type': 'application/json' },
    body: JSON.stringify({ canvas_note_id: null }),
  });
  const closeBody = await closeRes.json();
  assert(closeRes.status === 200 && closeBody.canvasNoteId === null, 'POST /v1/chats/:id with canvas_note_id: null clears the canvas focus');

  server5.close();
}

// --- Part 7: user-first turn persistence, reasoning, retry and edit-resend, fork ---
{
  const userId7 = '77777777-7777-7777-7777-777777777777';
  let turnCount = 0;
  let failNextTurn = false;
  // Distinguishes generateChatTitle's own forced-schema call by the tool it offers, so title
  // generation doesn't consume a scripted reply or invent reasoning on the chat's transcript.
  const persistenceLlm = {
    name: 'persistence',
    async complete(_messages, toolDefs = []) {
      if (toolDefs.some((t) => t.name === 'set_title')) {
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: 'title', name: 'set_title', arguments: { title: 'A generated title' } }],
        };
      }
      turnCount += 1;
      if (failNextTurn) {
        failNextTurn = false;
        throw new Error('provider exploded before replying');
      }
      return {
        message: { role: 'assistant', content: `reply ${turnCount}` },
        toolCalls: [],
        reasoning: `reasoning ${turnCount}`,
      };
    },
  };
  const chats7 = createFakeChatSessionStore();
  const server7 = startHttpServer({
    routes: composeRoutes(),
    llm: persistenceLlm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('good-key-7:77777777-7777-7777-7777-777777777777'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: chats7,
    adminApiKey: 'unused-in-this-part',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server7.once('listening', resolve));
  const base7 = `http://127.0.0.1:${server7.address().port}`;
  const auth7 = { authorization: 'Bearer good-key-7', 'content-type': 'application/json' };
  const postTurn = (chatId, content, history = []) =>
    fetch(`${base7}/v1/chat/completions`, {
      method: 'POST',
      headers: auth7,
      body: JSON.stringify({ messages: [...history, { role: 'user', content }], chat_id: chatId }),
    });
  const getChat7 = async (chatId) => (await fetch(`${base7}/v1/chats/${chatId}`, { headers: auth7 })).json();

  // --- reasoning persists on the assistant row and comes back from GET /v1/chats/:id ---
  const reasoningChat = await chats7.createChat(userId7, { title: 'Already named' });
  const reasoningRes = await postTurn(reasoningChat.chatId, 'hello reasoner');
  assert(reasoningRes.status === 200, 'a successful persisted turn still returns 200');
  const reasoningBody = await reasoningRes.json();
  assert(
    reasoningBody.choices[0].message.content === 'reply 1' &&
      Object.keys(reasoningBody).sort().join(',') === 'choices,created,id,model,object',
    'the non-streaming response shape is unchanged — reasoning is not leaked into the OpenAI-shaped body',
  );
  const afterReasoning = await getChat7(reasoningChat.chatId);
  assert(afterReasoning.messages.length === 2, 'the persisted turn kept its user + assistant pair');
  assert(
    afterReasoning.messages[1].reasoning === 'reasoning 1' && afterReasoning.messages[1].content === 'reply 1',
    'GET /v1/chats/:id returns the assistant reasoning separately from its content',
  );
  assert(
    afterReasoning.messages[0].reasoning === undefined,
    'the persisted user row has no reasoning',
  );

  // --- a provider failure leaves exactly the user row; a same-content retry does not duplicate it ---
  const retryChat = await chats7.createChat(userId7, {}); // still "New chat"
  failNextTurn = true;
  const failedRes = await postTurn(retryChat.chatId, 'retry me');
  assert(failedRes.status === 500, 'a provider failure after the user message was persisted returns 500');
  const afterFailure = await getChat7(retryChat.chatId);
  assert(
    afterFailure.messages.length === 1 &&
      afterFailure.messages[0].role === 'user' &&
      afterFailure.messages[0].content === 'retry me',
    'user-first ordering: the failed turn left exactly one user row and no assistant row',
  );
  assert(afterFailure.session.title === 'New chat', 'the failed first turn did not title the chat');

  const retryRes = await postTurn(retryChat.chatId, 'retry me');
  assert(retryRes.status === 200, 'retrying the same user content succeeds');
  const afterRetry = await getChat7(retryChat.chatId);
  const retryUserRows = afterRetry.messages.filter((m) => m.role === 'user');
  assert(
    retryUserRows.length === 1 && retryUserRows[0].content === 'retry me',
    'the retry did not create a second user row',
  );
  assert(
    afterRetry.messages.length === 2 && afterRetry.messages[1].role === 'assistant',
    'the successful retry appended exactly one assistant row',
  );
  assert(
    afterRetry.session.title === 'A generated title',
    'a successful retry titles the chat even though the first turn failed (first assistant reply, not empty session)',
  );

  // --- edit-resend: truncate from the old user row, resend history + the edited content ---
  const editChat = await chats7.createChat(userId7, { title: 'Already named' });
  await postTurn(editChat.chatId, 'first q');
  await postTurn(editChat.chatId, 'second q', [{ role: 'user', content: 'first q' }]);
  // The second turn's client array only carried the first user row (its assistant reply was added
  // server-side), which is enough for the history it sends back below. Re-read for exact rows.
  const seededEdit = await getChat7(editChat.chatId);
  assert(seededEdit.messages.length === 4, 'two persisted turns are four rows');
  const secondUser = seededEdit.messages.find((m) => m.role === 'user' && m.content === 'second q');
  const truncateEditRes = await fetch(
    `${base7}/v1/chats/${editChat.chatId}/messages/${secondUser.messageId}/truncate`,
    { method: 'POST', headers: auth7 },
  );
  assert(truncateEditRes.status === 200, 'truncating from the message being edited succeeds');
  const beforeEdit = await getChat7(editChat.chatId);
  assert(beforeEdit.messages.length === 2, 'the edited turn and its reply are gone before the resend');

  const editRes = await postTurn(editChat.chatId, 'second q edited', [
    { role: 'user', content: beforeEdit.messages[0].content },
    { role: 'assistant', content: beforeEdit.messages[1].content },
  ]);
  assert(editRes.status === 200, 'the edit-resend succeeds');
  const afterEdit = await getChat7(editChat.chatId);
  assert(afterEdit.messages.length === 4, 'the edit resend appended one user row and one assistant row');
  assert(
    afterEdit.messages[2].role === 'user' && afterEdit.messages[2].content === 'second q edited',
    'the edited user message is persisted as a new row (dedupe did not swallow it)',
  );
  assert(
    afterEdit.messages[3].role === 'assistant' && afterEdit.messages[3].reasoning === `reasoning ${turnCount}`,
    'a new assistant row with its own reasoning follows the edited user row',
  );
  assert(
    afterEdit.messages.filter((m) => m.role === 'user').length === 2,
    'the earlier user row survives an edit resend exactly once',
  );

  // --- fork copies the assistant reasoning ---
  const forkRes = await fetch(`${base7}/v1/chats/${reasoningChat.chatId}/fork`, {
    method: 'POST',
    headers: auth7,
    body: JSON.stringify({ from_message_id: afterReasoning.messages[1].messageId }),
  });
  const forked = await forkRes.json();
  assert(forkRes.status === 201, 'forking at the assistant reply succeeds');
  const forkedDetail = await getChat7(forked.chatId);
  assert(
    forkedDetail.messages.length === 2 && forkedDetail.messages[1].reasoning === 'reasoning 1',
    'the fork copied the assistant reasoning onto its new message row',
  );
  assert(
    forkedDetail.messages[1].content === 'reply 1' &&
      forkedDetail.messages[1].messageId !== afterReasoning.messages[1].messageId,
    'the fork still copies the reply content under a fresh message id',
  );

  server7.close();
}

// --- Part 8: in-place edit and swipe routes (message variants), and getChat metadata ---
{
  const chats8 = createFakeChatSessionStore();
  const server8 = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('good-key-8:88888888-8888-8888-8888-888888888888'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: chats8,
    adminApiKey: 'unused-in-this-part',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server8.once('listening', resolve));
  const base8 = `http://127.0.0.1:${server8.address().port}`;
  const userId8 = '88888888-8888-8888-8888-888888888888';
  const auth8 = { authorization: 'Bearer good-key-8', 'content-type': 'application/json' };

  const chat8 = await chats8.createChat(userId8, { title: 'Variants route scratch' });
  await chats8.appendMessages(userId8, chat8.chatId, [
    { role: 'user', content: 'first q' },
    { role: 'assistant', content: 'first a', reasoning: 'first reasoning' },
  ]);
  await chats8.appendMessages(userId8, chat8.chatId, [
    { role: 'user', content: 'second q' },
    { role: 'assistant', content: 'second a', reasoning: 'second reasoning' },
  ]);
  const seeded8 = await chats8.getChat(userId8, chat8.chatId);
  const [u1, a1, u2, a2] = seeded8.messages;
  const editUrl = (mid) => `${base8}/v1/chats/${chat8.chatId}/messages/${mid}/edit`;
  const swipeUrl = (mid) => `${base8}/v1/chats/${chat8.chatId}/messages/${mid}/swipe`;

  const editNoAuthRes = await fetch(editUrl(u1.messageId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'nope' }),
  });
  assert(editNoAuthRes.status === 401, 'POST .../edit with no auth returns 401');

  for (const [label, body] of [
    ['a missing content field', {}],
    ['an empty string', { content: '' }],
    ['whitespace only', { content: '   ' }],
  ]) {
    const res = await fetch(editUrl(u1.messageId), {
      method: 'POST',
      headers: auth8,
      body: JSON.stringify(body),
    });
    assert(res.status === 400, `POST .../edit rejects ${label} with 400`);
  }

  const editUnknownRes = await fetch(editUrl('no-such-message-id'), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ content: 'anything' }),
  });
  assert(editUnknownRes.status === 404, 'POST .../edit for an unknown message id returns 404');

  const editRes = await fetch(editUrl(u1.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ content: 'first q edited' }),
  });
  const editBody = await editRes.json();
  assert(editRes.status === 200 && editBody.message.content === 'first q edited', 'POST .../edit returns 200 { message } with the new content');
  assert(
    editBody.message.messageId === u1.messageId && editBody.message.role === 'user',
    'the edited message keeps its id and role',
  );
  assert(
    editBody.message.swipes.index === 1 && editBody.message.swipes.count === 2,
    'the edit response carries the swipe metadata (prior content stashed as #0)',
  );
  assert(
    typeof editBody.message.activeSwipeId === 'string' && editBody.message.reasoning === undefined,
    'the edit response names the active swipe and carries no reasoning for a user edit',
  );

  const afterEdit8 = await (await fetch(`${base8}/v1/chats/${chat8.chatId}`, { headers: auth8 })).json();
  assert(
    afterEdit8.messages[0].content === 'first q edited' &&
      afterEdit8.messages[0].swipes.index === 1 &&
      afterEdit8.messages[0].swipes.count === 2,
    'GET /v1/chats/:id includes the swipe metadata automatically',
  );
  assert(afterEdit8.messages[1].swipes === undefined, 'a message never swiped/edited stays canonical in getChat');
  assert(afterEdit8.messages.length === 4 && afterEdit8.messages[3].content === 'second a', 'an edit does not truncate or reorder later messages');

  const noopRes = await fetch(editUrl(u1.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ content: 'first q edited' }),
  });
  const noopBody = await noopRes.json();
  assert(
    noopRes.status === 200 && noopBody.message.swipes.count === 2,
    're-posting the same content mints no extra swipe',
  );

  const badDirectionRes = await fetch(swipeUrl(a2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'sideways' }),
  });
  assert(badDirectionRes.status === 400, 'POST .../swipe rejects an unknown direction with 400');

  // Regeneration's LLM behavior (frames, variants, Stop, failure) is verify-regenerate.mjs's job.
  // Here only the route-level guards that must never reach a model: a non-tail target and a reply
  // with no conversation before it.
  const regenNonTailRes = await fetch(swipeUrl(a1.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'regenerate' }),
  });
  const regenNonTailBody = await regenNonTailRes.json();
  assert(regenNonTailRes.status === 404, 'regenerate on a non-last assistant reply returns 404 without calling a model');

  const historylessChat = await chats8.createChat(userId8, {});
  await chats8.appendMessages(userId8, historylessChat.chatId, [{ role: 'assistant', content: 'orphan reply' }]);
  const historylessRows = (await chats8.getChat(userId8, historylessChat.chatId)).messages;
  const regenHistorylessRes = await fetch(
    `${base8}/v1/chats/${historylessChat.chatId}/messages/${historylessRows[0].messageId}/swipe`,
    { method: 'POST', headers: auth8, body: JSON.stringify({ direction: 'regenerate' }) },
  );
  assert(regenHistorylessRes.status === 409, 'regenerate with no history before the reply answers 409, not a model call');
  assert(
    typeof regenNonTailBody.error === 'string' && regenNonTailBody.error.includes('not found'),
    'the non-tail regenerate rejection names the tail rule',
  );

  const notLastRes = await fetch(swipeUrl(a1.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'prev' }),
  });
  assert(notLastRes.status === 404, "swipe on a non-last assistant message returns 404");

  const userSwipeRes = await fetch(swipeUrl(u2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'prev' }),
  });
  assert(userSwipeRes.status === 404, 'swipe on a user message returns 404');

  const unknownSwipeRes = await fetch(swipeUrl('no-such-message-id'), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'next' }),
  });
  assert(unknownSwipeRes.status === 404, 'swipe for an unknown message id returns 404');

  // A failed or stopped turn leaves the user row on disk with no assistant reply after it. The
  // assistant row above it is still the last *assistant* row, but it is no longer the chat's tail,
  // so it must not be swipeable — the guard checks the last message itself, not a reverse scan.
  const trailingChat = await chats8.createChat(userId8, {});
  await chats8.appendMessages(userId8, trailingChat.chatId, [
    { role: 'user', content: 'question' },
    { role: 'assistant', content: 'answer' },
  ]);
  const trailingRows = (await chats8.getChat(userId8, trailingChat.chatId)).messages;
  await chats8.appendMessages(userId8, trailingChat.chatId, [{ role: 'user', content: 'retry me' }]);
  const trailingSwipeRes = await fetch(
    `${base8}/v1/chats/${trailingChat.chatId}/messages/${trailingRows[1].messageId}/swipe`,
    { method: 'POST', headers: auth8, body: JSON.stringify({ direction: 'prev' }) },
  );
  assert(
    trailingSwipeRes.status === 404,
    "a reply followed by a trailing user row (failed/stopped turn shape) is not swipeable",
  );

  // Give the last assistant reply two variants without an LLM call: an in-place edit is the same
  // variant path, so this is exactly the state a regeneration will produce next block.
  const editA2Res = await fetch(editUrl(a2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ content: 'second a edited' }),
  });
  const editA2Body = await editA2Res.json();
  assert(
    editA2Res.status === 200 && editA2Body.message.swipes.count === 2 && editA2Body.message.reasoning === undefined,
    'editing an assistant reply also stashes its prior text and drops the stale reasoning',
  );

  const prevRes = await fetch(swipeUrl(a2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'prev' }),
  });
  const prevBody = await prevRes.json();
  assert(
    prevRes.status === 200 &&
      Object.keys(prevBody).join(',') === 'message' &&
      prevBody.message.content === 'second a' &&
      prevBody.message.reasoning === 'second reasoning',
    'swipe prev returns the original content and its reasoning in { message }',
  );
  assert(
    prevBody.message.swipes.index === 0 && prevBody.message.swipes.count === 2,
    'the switched message carries the updated swipe index',
  );

  const atFirstRes = await fetch(swipeUrl(a2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'prev' }),
  });
  const atFirstBody = await atFirstRes.json();
  assert(
    atFirstRes.status === 200 && atFirstBody.status === 'no_earlier_swipe' && atFirstBody.message === undefined,
    'prev at the first variant answers 200 { status: no_earlier_swipe }',
  );

  const nextRes = await fetch(swipeUrl(a2.messageId), {
    method: 'POST',
    headers: auth8,
    body: JSON.stringify({ direction: 'next' }),
  });
  const nextBody = await nextRes.json();
  assert(
    nextRes.status === 200 && nextBody.message.content === 'second a edited',
    'swipe next returns to the newer variant',
  );

  // `next` at the newest variant is regeneration now, not an end-of-list answer — covered with a
  // real provider in verify-regenerate.mjs. Deliberately not exercised here: this part shares a
  // scripted stub and asserts variant counts that a regeneration would change.

  const finalDetail8 = await (await fetch(`${base8}/v1/chats/${chat8.chatId}`, { headers: auth8 })).json();
  assert(
    finalDetail8.messages[3].swipes.index === 1 && finalDetail8.messages[3].swipes.count === 2,
    'getChat reflects the variant the swipes left active',
  );

  server8.close();
}

// --- Admin timezone route (feeds handleChatCompletions's date-context line) ---
{
  const settings4 = createFakeSettingsStore();
  const server4 = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('good-key-4:44444444-4444-4444-4444-444444444444'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: createFakeChatSessionStore(),
    adminApiKey: 'the-admin-key',
    credentials: createFakeCredentialStore(),
    settings: settings4,
    llmProfiles,
  llmConnections,
  llmConnectionId: 'conn-deepseek',
  llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
    triggerRestart: () => {
      throw new Error('timezone changes must never trigger a restart');
    },
  });
  await new Promise((resolve) => server4.once('listening', resolve));
  const base4 = `http://127.0.0.1:${server4.address().port}`;

  const tzNoAuthRes = await fetch(`${base4}/v1/admin/timezone`);
  assert(tzNoAuthRes.status === 401, 'GET /v1/admin/timezone with no auth header returns 401');

  const tzDefaultRes = await fetch(`${base4}/v1/admin/timezone`, { headers: { authorization: 'Bearer the-admin-key' } });
  const tzDefaultBody = await tzDefaultRes.json();
  assert(
    tzDefaultRes.status === 200 && tzDefaultBody.timezone === 'UTC',
    'GET /v1/admin/timezone defaults to UTC before anything has been saved',
  );

  const tzBadRes = await fetch(`${base4}/v1/admin/timezone`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ value: 'Not/A_Real_Zone' }),
  });
  assert(tzBadRes.status === 400, 'POST /v1/admin/timezone rejects a name Intl does not recognize as a timezone');

  const tzOkRes = await fetch(`${base4}/v1/admin/timezone`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ value: 'America/New_York' }),
  });
  const tzOkBody = await tzOkRes.json();
  assert(
    tzOkRes.status === 200 && tzOkBody.timezone === 'America/New_York',
    'POST /v1/admin/timezone with a valid IANA name returns 200 immediately (not 202/restarting)',
  );
  assert(settings4.setCalls.some((c) => c.key === 'workspace_timezone' && c.value === 'America/New_York'), 'the settings store recorded the write');

  const tzAfterSaveRes = await fetch(`${base4}/v1/admin/timezone`, { headers: { authorization: 'Bearer the-admin-key' } });
  const tzAfterSaveBody = await tzAfterSaveRes.json();
  assert(tzAfterSaveBody.timezone === 'America/New_York', 'GET /v1/admin/timezone reflects the newly saved value with no restart required');

  server4.close();
}

// --- Usage route (user-scoped by default; ?scope=household is restricted once anyone is an admin) ---
{
  const usageRows = {
    totals: {
      calls: '2', ok_calls: '2', failed_calls: '0',
      prompt_tokens: '200', cached_input_tokens: '80', cache_write_tokens: '0',
      completion_tokens: '50', reasoning_tokens: '10', total_tokens: '250',
      cost_usd: '0.010000', cost_reported_calls: '2',
    },
  };
  // Who is an admin. '9999...' is the ordinary member key; '7777...' is the admin one. The fixture
  // models both halves of the real rule: open (nobody flagged -> everyone
  // allowed) and restricted (somebody made admin -> only that set). It is flipped from the test below.
  const flagged = new Set(['77777777-7777-7777-7777-777777777777']);
  let restricted = true;
  const usageReads = [];
  const createUsagePool = () => ({
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };
          if (sql.includes('as is_admin')) {
            return { rows: [{ is_admin: restricted ? flagged.has(params[0]) : true }] };
          }
          if (sql.includes('select private_sections from users')) {
            return { rows: [{ private_sections: flagged.has(params[0]) }] };
          }
          if (sql.includes('from llm_calls c')) usageReads.push({ sql, params });
          if (sql.includes('from llm_calls l')) {
            return { rows: [{ provider_key: 'opencode-go', calls: '4', cost_usd: '0.020000' }] };
          }
          if (sql.includes('order by c.created_at desc')) {
            return { rows: [{ call_id: 'c1', kind: 'chat', task_id: 't1', task_label: 'Chat', outcome: 'ok', model: 'm1', connection_name: 'conn', prompt_tokens: 100, cached_input_tokens: 40, cache_write_tokens: 0, completion_tokens: 25, reasoning_tokens: 5, total_tokens: 125, cost_usd: '0.005', created_at: '2026-11-04T00:00:00.000Z' }] };
          }
          if (sql.includes('date_trunc')) return { rows: [{ day: '2026-11-04', kind: 'chat', ...usageRows.totals }] };
          if (sql.includes('group by c.user_id')) return { rows: [{ user_id: '99999999-9999-9999-9999-999999999999', name: 'Member', ...usageRows.totals }] };
          if (sql.includes('group by c.model')) return { rows: [{ model: 'm1', connection_name: 'conn', ...usageRows.totals }] };
          if (sql.includes('group by c.kind')) return { rows: [{ kind: 'chat', ...usageRows.totals }] };
          if (sql.includes('count(*)::text as calls')) return { rows: [usageRows.totals] };
          throw new Error(`usage fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  });

  const server9 = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createUsagePool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('good-key-9:99999999-9999-9999-9999-999999999999,admin-key-9:77777777-7777-7777-7777-777777777777'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: createFakeChatSessionStore(),
    adminApiKey: 'the-admin-key',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles,
    llmConnections,
    llmConnectionId: 'conn-deepseek',
    llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server9.once('listening', resolve));
  const base9 = `http://127.0.0.1:${server9.address().port}`;

  const usageNoAuth = await fetch(`${base9}/v1/usage`);
  assert(usageNoAuth.status === 401, 'GET /v1/usage with no auth returns 401');

  const usageBadDays = await fetch(`${base9}/v1/usage?days=wat`, { headers: { authorization: 'Bearer good-key-9' } });
  assert(usageBadDays.status === 400, 'GET /v1/usage rejects a non-numeric day range with 400');

  const usageBadKind = await fetch(`${base9}/v1/usage?kind=not-a-kind`, { headers: { authorization: 'Bearer good-key-9' } });
  assert(usageBadKind.status === 400, 'GET /v1/usage rejects an unknown kind with 400');

  const usageBadScope = await fetch(`${base9}/v1/usage?scope=everyone`, { headers: { authorization: 'Bearer good-key-9' } });
  assert(usageBadScope.status === 400, 'GET /v1/usage rejects an unknown scope with 400 rather than defaulting');

  const usageRes = await fetch(`${base9}/v1/usage?days=7&kind=chat`, { headers: { authorization: 'Bearer good-key-9' } });
  const usageBody = await usageRes.json();
  assert(usageRes.status === 200, 'GET /v1/usage returns 200 for an authenticated caller');
  assert(usageBody.kind === 'chat' && usageBody.days === 7, 'the response echoes the requested kind and range');
  assert(usageBody.totals.totalTokens === 250, 'the response carries the aggregated token total');
  assert(usageBody.recent[0].taskLabel === 'Chat', 'recent calls carry the joined task label');
  assert(usageBody.byKind.length === 3, 'the summary dimensions still fill every kind');
  assert(usageBody.scope === 'user', 'a request with no scope is a personal report');
  assert(usageBody.byUser.length === 0, 'a personal report carries no per-member breakdown');
  assert(
    usageReads.every((entry) => entry.params[0] === '99999999-9999-9999-9999-999999999999'),
    'a personal report scopes every read to the authenticated member',
  );

  const householdRefused = await fetch(`${base9}/v1/usage?scope=household`, { headers: { authorization: 'Bearer good-key-9' } });
  assert(
    householdRefused.status === 403,
    'with someone made admin, a non-admin member asking for scope=household gets 403',
  );

  usageReads.length = 0;
  const householdRes = await fetch(`${base9}/v1/usage?scope=household`, { headers: { authorization: 'Bearer admin-key-9' } });
  const householdBody = await householdRes.json();
  assert(householdRes.status === 200, 'an admin member asking for scope=household gets 200');
  assert(householdBody.scope === 'household', 'the household response says so in its own scope field');
  assert(householdBody.byUser.length === 1 && householdBody.byUser[0].name === 'Member', 'the household report carries the per-member breakdown');
  assert(
    usageReads.length > 0 && usageReads.every((entry) => entry.params[0] === null),
    'a household report drops the per-user filter on every read',
  );

  // Open mode: with nobody flagged, the same request from the same ordinary member succeeds.
  restricted = false;
  const openRes = await fetch(`${base9}/v1/usage?scope=household`, { headers: { authorization: 'Bearer good-key-9' } });
  assert(
    openRes.status === 200,
    'with nobody flagged, any member can read scope=household (open until configured)',
  );

  // --- Limits: household-wide and admin-gated, with every provider present even when unreadable ---
  {
    const { resetProviderLimitsCache } = await import('../dist/io/providerLimits/cache.js');
    resetProviderLimitsCache();

    restricted = true;
    const limitsRefused = await fetch(`${base9}/v1/usage/limits`, { headers: { authorization: 'Bearer good-key-9' } });
    assert(limitsRefused.status === 403, 'a non-admin member asking for provider limits gets 403');

    const limitsNoAuth = await fetch(`${base9}/v1/usage/limits`);
    assert(limitsNoAuth.status === 401, 'GET /v1/usage/limits with no auth returns 401');

    const limitsRes = await fetch(`${base9}/v1/usage/limits`, { headers: { authorization: 'Bearer admin-key-9' } });
    const limitsBody = await limitsRes.json();
    assert(limitsRes.status === 200, 'an admin reading provider limits gets 200');
    // This fixture saves no provider keys, so nothing may reach the internet: every keyed provider
    // must come back `missing` rather than being fetched.
    assert(
      Array.isArray(limitsBody.providers) && limitsBody.providers.length === 7,
      'every provider gets a card, including the ones with nothing to read',
    );
    assert(
      limitsBody.providers.every((provider) => provider.state !== 'ok'),
      'no provider reads `ok` in a fixture with no saved key — nothing was asked',
    );
    assert(
      limitsBody.providers.find((provider) => provider.id === 'gemini').state === 'unsupported',
      'a provider with no usage API says so rather than reading as missing',
    );
    assert(
      !JSON.stringify(limitsBody).includes('api_key'),
      'the limits report never carries a credential name or value to the client',
    );
    assert(typeof limitsBody.generatedAt === 'string' && limitsBody.cacheSeconds === 60, 'the report states when it was read and how long it is reused');

    // Second call inside the window: same generatedAt, so the page is not silently re-reading.
    const repeat = await fetch(`${base9}/v1/usage/limits`, { headers: { authorization: 'Bearer admin-key-9' } });
    const repeatBody = await repeat.json();
    assert(repeatBody.generatedAt === limitsBody.generatedAt, 'a second request inside the cache window reuses the reading');

    resetProviderLimitsCache();
  }

  server9.close();
}

// --- Household members, the admin flag, and Access revocation (Settings → Users) ---
// `is_admin` now gates the /v1/admin/* surface for Access identities, so a wrong answer here both
// widens administration and hides the private-sections split. Gated by the static admin key for
// the static key path, deliberately NOT by is_admin.
{
  const users = new Map([
    ['aaaa0000-0000-0000-0000-000000000001', { name: 'Dana', email: 'dana@example.com', isAdmin: true, privateSections: true }],
    ['aaaa0000-0000-0000-0000-000000000002', { name: 'Alex', email: 'alex@example.com', isAdmin: false, privateSections: false }],
    ['00000000-0000-0000-0000-000000000000', { name: 'system', email: null, isAdmin: false, privateSections: false }],
  ]);
  const createUsersPool = () => ({
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };
          const asRows = (entries) => ({
            rows: entries.map(([user_id, row]) => ({
              user_id,
              name: row.name,
              email: row.email,
              is_admin: row.isAdmin,
              private_sections: row.privateSections,
              email_synced_at: row.emailSyncedAt ?? null,
            })),
          });
          if (sql.includes('as is_admin')) {
            // "flagged, or nobody flagged" — the same shape io/users.ts's ADMIN_QUERY has.
            const row = users.get(params[0]);
            const anyoneFlagged = [...users.entries()]
              .some(([id, u]) => u.isAdmin && id !== '00000000-0000-0000-0000-000000000000');
            return { rows: [{ is_admin: row?.isAdmin === true || !anyoneFlagged }] };
          }
          if (sql.includes('select private_sections from users')) {
            // The literal flag (/v1/whoami's `flagged`), no open-until-configured rule.
            return { rows: [{ private_sections: users.get(params[0])?.privateSections === true }] };
          }
          // io/users.ts's findById — matched on the full column list so it cannot swallow the
          // ADMIN_QUERY or hasPrivateSectionsIn, which also mention "from users where user_id".
          if (sql.includes('select user_id, name, email, is_admin, private_sections, email_synced_at from users where user_id = $1::uuid')) {
            const row = users.get(params[0]);
            return row ? asRows([[params[0], row]]) : { rows: [] };
          }
          if (sql.includes('from users') && sql.includes('order by created_at')) {
            // The real query excludes the seeded system row; imitate that so the assertion below
            // proves the filter is carried by the SQL rather than by the fixture.
            return asRows([...users.entries()].filter(([user_id]) => user_id !== '00000000-0000-0000-0000-000000000000'));
          }
          if (sql.includes('update users set is_admin')) {
            const row = users.get(params[0]);
            if (!row) return { rows: [] };
            row.isAdmin = params[1];
            return asRows([[params[0], row]]);
          }
          if (sql.includes('update users set private_sections = $2')) {
            const row = users.get(params[0]);
            if (!row) return { rows: [] };
            row.privateSections = params[1];
            return asRows([[params[0], row]]);
          }
          if (sql.includes('update users set email = null, email_synced_at = null')) {
            const row = users.get(params[0]);
            if (!row) return { rows: [] };
            row.email = null;
            row.emailSyncedAt = null;
            return asRows([[params[0], row]]);
          }
          // Changing an address clears the sync marker in the same statement (io/users.ts's
          // update() adds both columns), so this is the shape the real route emits.
          if (sql.includes('update users set email = $2, email_synced_at = $3')) {
            const row = users.get(params[0]);
            if (!row) return { rows: [] };
            row.email = params[1];
            row.emailSyncedAt = params[2];
            return asRows([[params[0], row]]);
          }
          // A name-only patch.
          if (sql.includes('update users set name = $2')) {
            const row = users.get(params[0]);
            if (!row) return { rows: [] };
            row.name = params[1];
            return asRows([[params[0], row]]);
          }
          // app_member_apply_role: the one door that writes the privileged columns. After 0126 the
          // app role cannot UPDATE is_admin at all, so every role change comes through this call —
          // which is also what makes the assertion "a package cannot promote itself" meaningful.
          if (sql.includes('app_member_apply_role')) {
            const [userId, admin, priv] = params;
            const row = users.get(userId);
            if (!row) return { rows: [] };
            if (admin !== null && admin !== undefined) row.isAdmin = admin;
            if (priv !== null && priv !== undefined) row.privateSections = priv;
            return { rows: [{}] };
          }
          // create() now writes only the two columns dibbler_app may insert; the flags follow
          // through the door above.
          if (sql.includes('insert into users (name, email)')) {
            const userId = `aaaa0000-0000-0000-0000-00000000010${users.size}`;
            const row = { name: params[0], email: params[1], isAdmin: false, privateSections: false };
            users.set(userId, row);
            return asRows([[userId, row]]);
          }
          if (sql.includes('insert into users')) {
            const userId = `aaaa0000-0000-0000-0000-00000000010${users.size}`;
            const row = { name: params[0], email: params[1], isAdmin: params[2], privateSections: params[3] };
            users.set(userId, row);
            return asRows([[userId, row]]);
          }
          throw new Error(`users fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  });

  // Per-user integration stores (0099). The real ones are encrypted and RLS-scoped; these record
  // writes so the route tests can prove each write landed under the caller's own user id.
  const credentialRows = new Map(); // `${userId}:${name}` -> { value, label }
  const userCredentialFake = {
    async list(userId) {
      return ['github_token', 'google_gmail_refresh_token', 'google_calendar_refresh_token', 'notion_token'].map((name) => {
        const row = credentialRows.get(`${userId}:${name}`);
        return {
          name,
          configured: Boolean(row),
          updatedAt: row ? '2026-01-01T00:00:00.000Z' : null,
          label: row?.label ?? null,
        };
      });
    },
    async set(userId, name, value, label) {
      credentialRows.set(`${userId}:${name}`, { value, label });
    },
    async delete(userId, name) {
      credentialRows.delete(`${userId}:${name}`);
    },
  };
  const integrationRows = new Map(); // `${userId}:${key}` -> value
  const userIntegrationSettingsFake = {
    async list(userId) {
      return [...integrationRows.entries()]
        .filter(([key]) => key.startsWith(`${userId}:`))
        .map(([key, value]) => ({
          key: key.slice(userId.length + 1),
          value,
          updatedAt: '2026-01-01T00:00:00.000Z',
        }));
    },
    async get(userId, key) {
      return integrationRows.get(`${userId}:${key}`);
    },
    async set(userId, key, value) {
      integrationRows.set(`${userId}:${key}`, value);
    },
    async delete(userId, key) {
      integrationRows.delete(`${userId}:${key}`);
    },
  };

  const server10 = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createUsersPool()),
    // The role door lives on the ops connection after 0126. The fixture gives both deps the same
    // fake because it is modelling the *wiring*, not the privilege boundary (which the deployed
    // check asserts against the real database).
    memberOpsDb: createPostgresClient(createUsersPool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('member-key-10:aaaa0000-0000-0000-0000-000000000002'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: createFakeChatSessionStore(),
    adminApiKey: 'the-admin-key',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    userCredentials: userCredentialFake,
    userIntegrationSettings: userIntegrationSettingsFake,
    oauthState: createOAuthStateSigner('verify-oauth-state-secret'),
    userIntegrations: {
      gmail: async () => undefined,
      googleCalendar: async () => undefined,
      notion: async () => undefined,
    },
    llmProfiles,
    llmConnections,
    llmConnectionId: 'conn-deepseek',
    llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server10.once('listening', resolve));
  const base10 = `http://127.0.0.1:${server10.address().port}`;

  const usersNoAuth = await fetch(`${base10}/v1/admin/users`);
  assert(usersNoAuth.status === 401, 'GET /v1/admin/users with no admin key returns 401');

  const usersAsMember = await fetch(`${base10}/v1/admin/users`, { headers: { authorization: 'Bearer member-key-10' } });
  assert(usersAsMember.status === 401, 'a household member key cannot list members — this route is admin-key only');

  const usersList = await fetch(`${base10}/v1/admin/users`, { headers: { authorization: 'Bearer the-admin-key' } });
  const usersListBody = await usersList.json();
  assert(usersList.status === 200 && usersListBody.users.length === 2, 'GET /v1/admin/users lists every member');
  assert(
    usersListBody.users.every((u) => u.name !== 'system'),
    'the seeded non-human system row is not offered as a member to promote',
  );
  assert(
    usersListBody.users.find((u) => u.name === 'Dana')?.isAdmin === true,
    'the list carries each member\'s is_admin flag',
  );
  assert(
    usersListBody.users.find((u) => u.name === 'Alex')?.email === 'alex@example.com',
    'the list carries each member\'s Cloudflare Access email',
  );
  assert(
    usersListBody.openUntilConfigured === false,
    'with somebody flagged, the panel reports that administration is restricted (not open mode)',
  );

  // /v1/whoami's two readings are now different columns: isAdmin is the admin role (open-until-
  // configured), `flagged` is the private-sections flag. Alex is neither, and someone else IS an
  // admin, so both must be false rather than inheriting the open-mode rule.
  const memberWhoami = await (await fetch(`${base10}/v1/whoami`, { headers: { authorization: 'Bearer member-key-10' } })).json();
  assert(
    memberWhoami.userId === 'aaaa0000-0000-0000-0000-000000000002'
      && memberWhoami.flagged === false
      && memberWhoami.isAdmin === false,
    'a non-admin, non-flagged member gets isAdmin=false and flagged=false from /v1/whoami',
  );

  // The private-sections flag is independent of the admin role: granting admin must NOT grant the
  // private sections, and granting the private sections must not grant admin.
  const grantAdmin = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: true }),
  });
  assert(grantAdmin.status === 200, 'granting admin succeeds');
  const afterGrantAdmin = await (await fetch(`${base10}/v1/whoami`, { headers: { authorization: 'Bearer member-key-10' } })).json();
  assert(
    afterGrantAdmin.isAdmin === true && afterGrantAdmin.flagged === false,
    'granting admin does not also grant the private Urge/Quotes sections',
  );
  await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: false }),
  });

  const grantPrivate = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ privateSections: true }),
  });
  assert(grantPrivate.status === 200, 'granting the private sections succeeds');
  const afterGrantPrivate = await (await fetch(`${base10}/v1/whoami`, { headers: { authorization: 'Bearer member-key-10' } })).json();
  assert(
    afterGrantPrivate.flagged === true && afterGrantPrivate.isAdmin === false,
    'the private-sections flag reads back as flagged=true without granting admin',
  );
  // Reset so the "open mode" assertions below start from the state they expect.
  await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ privateSections: false }),
  });

  const badBody = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: 'yes' }),
  });
  assert(badBody.status === 400, 'POST /v1/admin/users/<id> rejects a non-boolean isAdmin');

  const grant = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: true }),
  });
  const grantBody = await grant.json();
  assert(grant.status === 200 && grantBody.user.isAdmin === true, 'flagging a member returns the updated row');

  const unknownUser = await fetch(`${base10}/v1/admin/users/bbbb0000-0000-0000-0000-000000000099`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: true }),
  });
  assert(unknownUser.status === 404, 'an unknown user id is 404, not a silent no-op');

  // Unflagging the last one is allowed, and means "open": the household report becomes visible to
  // every member again. There is no lockout to guard against, so this must NOT be a 400.
  const unflagAlex = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: false }),
  });
  assert(unflagAlex.status === 200, 'unflagging one of two flagged members is allowed');

  const unflagLast = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000001`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: false }),
  });
  assert(
    unflagLast.status === 200,
    'unflagging the last member is allowed — it re-opens the report to everyone rather than locking it away',
  );
  const afterUnflag = await (await fetch(`${base10}/v1/admin/users`, { headers: { authorization: 'Bearer the-admin-key' } })).json();
  assert(
    afterUnflag.users.every((u) => u.isAdmin === false),
    'nobody is flagged after the household returns to open mode',
  );
  assert(
    afterUnflag.openUntilConfigured === true,
    'with nobody flagged, the list reports open mode so the UI can say every member is an admin',
  );

  // Open until configured, at the HTTP boundary: with nobody an admin, an Access identity that is
  // not flagged still passes the admin gate. This is what makes "flag the first admin" possible
  // without a data step, and it is the behaviour the static admin key shares.
  const openModeAccess = await fetch(`${base10}/v1/admin/users`, {
    headers: { 'cf-access-jwt-assertion': 'non-admin-access-jwt' },
  });
  assert(
    openModeAccess.status === 200,
    'while nobody is an admin, any resolvable Access identity may administer (open until configured)',
  );

  // Once somebody is flagged, the same identity is refused — the gate really does read the flag.
  await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000001`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: true }),
  });
  const restrictedAccess = await fetch(`${base10}/v1/admin/users`, {
    headers: { 'cf-access-jwt-assertion': 'non-admin-access-jwt' },
  });
  assert(
    restrictedAccess.status === 401,
    'once someone is an admin, a non-admin Access identity is refused by the admin gate',
  );
  const adminKeyStillWorks = await fetch(`${base10}/v1/admin/users`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(
    adminKeyStillWorks.status === 200,
    'the static admin key still reaches the panel even when it is restricted to flagged admins',
  );
  await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000001`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: false }),
  });

  // --- My settings: the caller's own profile (GET/PATCH /v1/me) ---
  // User-scoped, never admin-gated: every member must be able to read and rename themselves
  // without the admin key. The sign-in email is read-only here because it is the Access mapping.
  const meAnonymous = await fetch(`${base10}/v1/me`);
  assert(meAnonymous.status === 401, 'GET /v1/me without a household identity is refused');

  const meRes = await fetch(`${base10}/v1/me`, { headers: { authorization: 'Bearer member-key-10' } });
  const meBody = await meRes.json();
  assert(meRes.status === 200, 'GET /v1/me returns the caller\'s own profile with the household key');
  assert(
    meBody.userId === 'aaaa0000-0000-0000-0000-000000000002' && meBody.name === 'Alex',
    'the profile is resolved from the key\'s user_id, not from anything in the request',
  );
  assert(meBody.email === 'alex@example.com', 'the profile reports the sign-in email for display');

  const renamed = await fetch(`${base10}/v1/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: 'Bearer member-key-10' },
    body: JSON.stringify({ name: 'Alex Renamed', email: 'attacker@example.com' }),
  });
  const renamedBody = await renamed.json();
  assert(renamed.status === 200 && renamedBody.name === 'Alex Renamed', 'PATCH /v1/me changes the display name');
  assert(
    renamedBody.email === 'alex@example.com',
    'PATCH /v1/me ignores an email in the body — the Access mapping is an admin decision',
  );

  const emptyName = await fetch(`${base10}/v1/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: 'Bearer member-key-10' },
    body: JSON.stringify({ name: '   ' }),
  });
  assert(emptyName.status === 400, 'PATCH /v1/me rejects a blank display name');

  // The admin key is not a member identity: it opens /v1/admin/*, but /v1/me has no row to read.
  const meWithAdminKey = await fetch(`${base10}/v1/me`, { headers: { authorization: 'Bearer the-admin-key' } });
  assert(
    meWithAdminKey.status === 401,
    'the static admin key is not a household identity, so /v1/me does not accept it',
  );


  // --- Per-member integrations (0099) ---
  const integrationsAnon = await fetch(`${base10}/v1/me/integrations`);
  assert(integrationsAnon.status === 401, 'GET /v1/me/integrations without an identity is refused');

  const integrationsEmptyRes = await fetch(`${base10}/v1/me/integrations`, {
    headers: { authorization: 'Bearer member-key-10' },
  });
  const integrationsEmpty = await integrationsEmptyRes.json();
  assert(integrationsEmptyRes.status === 200, "GET /v1/me/integrations returns the caller's own connections");
  assert(
    integrationsEmpty.gmail.connected === false
      && integrationsEmpty.calendar.connected === false
      && integrationsEmpty.notion.connected === false,
    'nothing is connected for a fresh member — there is no household fallback',
  );
  assert(
    integrationsEmpty.googleAppConfigured === false,
    'the status says whether an admin has configured the Google OAuth app',
  );

  const notionSaveRes = await fetch(`${base10}/v1/me/integrations/notion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer member-key-10' },
    body: JSON.stringify({ token: 'secret_notion', dataSourceId: 'ds-abc' }),
  });
  assert(notionSaveRes.status === 200, "POST /v1/me/integrations/notion stores the caller's own values");
  assert(
    credentialRows.get('aaaa0000-0000-0000-0000-000000000002:notion_token')?.value === 'secret_notion',
    'the Notion token was written under the caller, not the household',
  );
  assert(
    integrationRows.get('aaaa0000-0000-0000-0000-000000000002:notion_lists_data_source_id') === 'ds-abc',
    'the Notion data source id is stored per member',
  );

  const notionConnected = await (
    await fetch(`${base10}/v1/me/integrations`, { headers: { authorization: 'Bearer member-key-10' } })
  ).json();
  assert(
    notionConnected.notion.connected === true && notionConnected.notion.dataSourceId === 'ds-abc',
    "the status reflects the member's own Notion connection",
  );

  const authUrlNoAppRes = await fetch(`${base10}/v1/me/integrations/gmail/auth-url`, {
    headers: { authorization: 'Bearer member-key-10' },
  });
  assert(
    authUrlNoAppRes.status === 400,
    'a Google auth URL is refused until an admin configures the OAuth client id',
  );

  const notionDisconnectRes = await fetch(`${base10}/v1/me/integrations/notion`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer member-key-10' },
  });
  assert(notionDisconnectRes.status === 200, "DELETE /v1/me/integrations/notion disconnects the caller's grant");
  assert(
    !integrationRows.has('aaaa0000-0000-0000-0000-000000000002:notion_lists_data_source_id'),
    'disconnect clears the per-member data source id',
  );

  // The old household surfaces must be gone, not merely hidden in the UI.
  const oldNotionAdminRes = await fetch(`${base10}/v1/admin/notion-settings`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(oldNotionAdminRes.status === 404, 'the household Notion settings route is gone — Notion is per member');
  const oldGoogleAuthRes = await fetch(`${base10}/v1/admin/google-calendar/auth-url`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(oldGoogleAuthRes.status === 404, 'the admin Google auth-url route is gone — connections are per member');

  // --- Adding a member by Gmail address ---
  const created = await fetch(`${base10}/v1/admin/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'Sam', email: 'Sam@Example.com' }),
  });
  const createdBody = await created.json();
  assert(created.status === 201, 'POST /v1/admin/users creates a member');
  assert(
    createdBody.user.email === 'sam@example.com',
    'the address is stored lowercased so the Access lookup matches case-insensitively',
  );
  assert(
    typeof createdBody.next === 'string' && createdBody.next.includes('Cloudflare Access'),
    'the response says the address still has to be admitted by Cloudflare before sign-in works',
  );

  const badEmail = await fetch(`${base10}/v1/admin/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'Nope', email: 'not-an-address' }),
  });
  assert(badEmail.status === 400, 'POST /v1/admin/users rejects a malformed address');

  const noName = await fetch(`${base10}/v1/admin/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ email: 'someone@example.com' }),
  });
  assert(noName.status === 400, 'POST /v1/admin/users rejects a missing name (users.name is not null)');

  // --- Revoking access is not deleting the member ---
  const revoked = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002/access`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  const revokedBody = await revoked.json();
  assert(revoked.status === 200, 'DELETE /v1/admin/users/<id>/access revokes the mapping');
  assert(
    revokedBody.user.email === null && revokedBody.user.userId === 'aaaa0000-0000-0000-0000-000000000002',
    'revocation clears the email but keeps the member row and its id',
  );
  assert(
    typeof revokedBody.note === 'string' && revokedBody.note.includes('untouched'),
    'the response states explicitly that the member\'s data was not deleted',
  );

  const revokeUnknown = await fetch(`${base10}/v1/admin/users/bbbb0000-0000-0000-0000-000000000099/access`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer the-admin-key' },
  });
  assert(revokeUnknown.status === 404, 'revoking access for an unknown member is 404');

  // --- Changing an address or a name ---
  const changeEmail = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ email: 'Alex.New@Example.com' }),
  });
  const changeEmailBody = await changeEmail.json();
  assert(
    changeEmail.status === 200 && changeEmailBody.user.email === 'alex.new@example.com',
    'an email change is normalised and saved',
  );
  assert(
    changeEmailBody.user.accessSyncedAt === null,
    'changing the address clears the Cloudflare sync marker — the new one has never been pushed',
  );

  const rename = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ name: 'Alexandra' }),
  });
  const renameBody = await rename.json();
  assert(
    rename.status === 200 && renameBody.user.name === 'Alexandra',
    'a name-only patch updates just the name',
  );

  const emptyPatch = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({}),
  });
  assert(emptyPatch.status === 400, 'an empty patch is rejected rather than treated as a no-op');

  // The generic /:id route must not swallow the /access suffix — a POST there is an update, and a
  // DELETE there is not matched at all.
  const postToAccess = await fetch(`${base10}/v1/admin/users/aaaa0000-0000-0000-0000-000000000002/access`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ isAdmin: true }),
  });
  assert(postToAccess.status === 404, 'POST to the /access path is not treated as a member update');

  // --- Cloudflare Access sync: unconfigured is a state, not an error ---
  const syncUnconfigured = await fetch(`${base10}/v1/admin/access-sync`, {
    headers: { authorization: 'Bearer the-admin-key' },
  });
  const syncUnconfiguredBody = await syncUnconfigured.json();
  assert(
    syncUnconfigured.status === 200 && syncUnconfiguredBody.configured === false,
    'GET /v1/admin/access-sync answers 200 with configured=false when the integration is unset',
  );
  assert(
    typeof syncUnconfiguredBody.reason === 'string' && syncUnconfiguredBody.reason.includes('not configured'),
    'the unconfigured sync explains what is missing rather than failing silently',
  );

  const syncApplyUnconfigured = await fetch(`${base10}/v1/admin/access-sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({}),
  });
  assert(
    syncApplyUnconfigured.status === 409,
    'POST /v1/admin/access-sync refuses to pretend it pushed when the integration is unset',
  );

  server10.close();
}

// --- Private sections password + idle timeout (the Urge/Quotes prompt) ---
// Household-authenticated read, admin-key write: a flagged member's browser has to ask "is a
// password set?" without the admin key, while changing it is a Settings (admin) action.
{
  const settings11 = createFakeSettingsStore();
  const server11 = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([]),
    apiKeys: createApiKeyStore('member-key-11:55555555-5555-5555-5555-555555555555'),
    accessIdentity: createFakeAccessIdentityResolver(),
    chats: createFakeChatSessionStore(),
    adminApiKey: 'the-admin-key',
    credentials: createFakeCredentialStore(),
    settings: settings11,
    llmProfiles,
    llmConnections,
    llmConnectionId: 'conn-deepseek',
    llmModel: 'deepseek-v4-flash',
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server11.once('listening', resolve));
  const base11 = `http://127.0.0.1:${server11.address().port}`;

  const privNoAuth = await fetch(`${base11}/v1/private-sections`);
  assert(privNoAuth.status === 401, 'GET /v1/private-sections with no auth returns 401');

  const privDefault = await fetch(`${base11}/v1/private-sections`, { headers: { authorization: 'Bearer member-key-11' } });
  const privDefaultBody = await privDefault.json();
  assert(
    privDefault.status === 200 && privDefaultBody.password === '' && privDefaultBody.idleMinutes === 5,
    'GET /v1/private-sections defaults to an empty password and a five-minute idle timeout for a household member',
  );

  const privSetAsMember = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer member-key-11' },
    body: JSON.stringify({ password: 'nope' }),
  });
  assert(privSetAsMember.status === 401, 'a household member key cannot change the private-sections password');

  const privBadBody = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ password: 123 }),
  });
  assert(privBadBody.status === 400, 'POST /v1/admin/private-sections rejects a non-string password');

  const privBadTimeout = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ password: 'x', idle_minutes: 'soon' }),
  });
  assert(privBadTimeout.status === 400, 'POST /v1/admin/private-sections rejects a non-numeric idle timeout');

  const privSave = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ password: 'over-the-shoulder', idle_minutes: 12 }),
  });
  const privSaveBody = await privSave.json();
  assert(
    privSave.status === 200 && privSaveBody.password === 'over-the-shoulder' && privSaveBody.idleMinutes === 12,
    'POST /v1/admin/private-sections saves the password and timeout and reads both back',
  );
  assert(
    settings11.setCalls.some((c) => c.key === 'private_sections_password' && c.value === 'over-the-shoulder'),
    'the settings store recorded the private-sections password write',
  );
  assert(
    settings11.setCalls.some((c) => c.key === 'private_sections_idle_minutes' && c.value === '12'),
    'the settings store recorded the private-sections idle-timeout write',
  );

  const privClamp = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ password: 'over-the-shoulder', idle_minutes: 999 }),
  });
  const privClampBody = await privClamp.json();
  assert(
    privClampBody.idleMinutes === 240,
    'an out-of-range idle timeout clamps to four hours instead of being stored',
  );

  const privAfterSave = await fetch(`${base11}/v1/private-sections`, { headers: { authorization: 'Bearer member-key-11' } });
  const privAfterSaveBody = await privAfterSave.json();
  assert(
    privAfterSaveBody.password === 'over-the-shoulder',
    'GET /v1/private-sections reflects the saved password with no restart',
  );

  const privClear = await fetch(`${base11}/v1/admin/private-sections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer the-admin-key' },
    body: JSON.stringify({ password: '' }),
  });
  const privClearBody = await privClear.json();
  assert(
    privClear.status === 200 && privClearBody.password === '' && privClearBody.idleMinutes === 240,
    'an empty password clears the prompt without resetting the stored timeout',
  );

  server11.close();
}

// --- IRC settings, connections and download routes moved into the Books package ---
// These three blocks used to drive the composed core registry over HTTP. Both families are the
// Books package's now, and their stores are constructed from the package's own deps, so a core
// fixture cannot inject the fakes they were built against. The behavioural coverage moved with the
// routes: the Books package's scripts/verify-books-routes.mjs asserts the gating and every claimed path,
// and the stores themselves are covered by that package's verify-irc-connections and
// verify-irc-downloads suites.

if (process.exitCode) {
  console.error('\nserver verification FAILED');
  process.exit(1);
}
console.log('\nserver verification passed');
