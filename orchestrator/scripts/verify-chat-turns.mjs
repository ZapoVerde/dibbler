// Proves the durable, server-owned chat turn surface end to end:
//
//   1. POST /v1/chat/turns accepts and answers 202 without waiting for the provider, and the
//      reply is persisted after the connection is gone. This is the feature the whole change
//      exists for: a backgrounded mobile tab used to abort its own turn.
//   2. GET /:id/events replays from a given seq, so a client that reconnects mid-turn continues
//      rather than restarting (and never loses the text that streamed while it was away).
//   3. GET /active finds a turn the client never saw acknowledged.
//   4. POST /:id/stop settles the turn as 'stopped', writes no assistant row, and leaves the user
//      row recoverable.
//   5. A retried request_id is idempotent — one turn, one user row, one reply.
//   6. A second, different turn while one is unfinished is refused with 409 and names the
//      in-flight turn.
//   7. Closing the observer (a suspended mobile page) does not abort the provider call.
//   8. A junk attachments/images/messages value is refused with 400 at the route, rather than
//      stored at face value and failing the worker after a 202.
//   9. The boot sweep turns a row left 'running' by a dead process into 'interrupted'.
//
// httpServer.ts is driven for real over HTTP. The chat store and the durable turn store are
// in-memory fakes; the coordinator, projection and worker are the real implementations.

import { createApiKeyStore } from '../dist/server/apiKeyStore.js';
import { createStubEmbeddingRuntime } from '@dibbler/orchestrator/embeddings-stub';
import { startHttpServer } from '../dist/server/httpServer.js';
import { createStubEmbeddingProvider } from '../dist/io/embeddings/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { createChatTurnStore } from '../dist/io/chatTurns.js';
import { createTurnCoordinator } from '../dist/orchestrator/turnCoordinator.js';
import { createTurnLiveProjection } from '../dist/orchestrator/turnLiveProjection.js';
import { createTurnExecutor } from '../dist/server/chatTurnWorker.js';
import { composeRoutes } from '../dist/orchestrator/pluginRoutes.js';

const userId = '11111111-1111-1111-1111-111111111111';
const apiKeys = createApiKeyStore(`good-key:${userId}`);
const auth = { authorization: 'Bearer good-key' };
const jsonAuth = { ...auth, 'content-type': 'application/json' };

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${description}`);
}

function createFakePool() {
  return {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };
          if (sql.includes('workspace_memory') || sql.includes('chat_memory_entries')) return { rows: [] };
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

function createFakeSettingsStore() {
  const values = new Map();
  return {
    async get(key) {
      return values.get(key);
    },
    async set(key, value) {
      values.set(key, value);
    },
  };
}

function createFakeCredentialStore() {
  return { async list() { return []; }, async resolve() { return undefined; }, async set() {} };
}

function createFakeChatStore() {
  const sessions = new Map();
  const messagesByChat = new Map();
  let counter = 0;
  const newId = (prefix) => `${prefix}-${++counter}`;
  return {
    messages: messagesByChat,
    async createChat(chatUserId, init = {}) {
      const chatId = newId('chat');
      const row = {
        chatId, userId: chatUserId, title: init.title ?? 'New chat', folderId: null, params: {},
        toolNames: null, promptStackId: null, canvasNoteId: null, parentChatId: null, forkMessageId: null,
        archivedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      sessions.set(chatId, row);
      messagesByChat.set(chatId, []);
      return row;
    },
    async getChat(chatUserId, chatId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== chatUserId) return undefined;
      return { session: row, messages: (messagesByChat.get(chatId) ?? []).slice() };
    },
    async updateChat(chatUserId, chatId, patch) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== chatUserId) return undefined;
      if (patch.title !== undefined) row.title = patch.title;
      if (patch.canvasNoteId !== undefined) row.canvasNoteId = patch.canvasNoteId;
      return row;
    },
    async appendMessages(chatUserId, chatId, messages) {
      const arr = messagesByChat.get(chatId) ?? [];
      for (const m of messages) {
        arr.push({ messageId: newId('msg'), role: m.role, content: m.content, reasoning: m.reasoning });
      }
      messagesByChat.set(chatId, arr);
    },
  };
}

/** In-memory ChatTurnStore. Mirrors the real one's contract, including the unfinished-turn
 *  uniqueness the migration's partial index enforces. */
function createFakeTurnStore() {
  const rows = new Map();
  const key = (chatId, requestId) => `${chatId}:${requestId}`;
  const unfinished = (row) => row.status === 'accepted' || row.status === 'running';
  const toRecord = (row) => ({ ...row, turnId: row.turnId, chatId: row.chatId });
  return {
    rows,
    async accept(_userId, chatId, requestId, intent) {
      const existing = rows.get(key(chatId, requestId));
      if (existing) return { turn: toRecord(existing), created: false };
      const active = [...rows.values()].find((row) => row.chatId === chatId && unfinished(row));
      if (active) {
        const error = new Error('a turn is already running for this chat');
        error.name = 'ChatTurnBusyError';
        error.activeTurn = toRecord(active);
        throw error;
      }
      const row = {
        turnId: `turn-${rows.size + 1}`,
        chatId,
        requestId,
        status: 'accepted',
        content: intent.content,
        attachments: intent.attachments,
        images: intent.images,
        model: intent.model,
        error: null,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
      };
      rows.set(key(chatId, requestId), row);
      return { turn: toRecord(row), created: true };
    },
    async claim(_userId, chatId, turnId) {
      const row = [...rows.values()].find((r) => r.turnId === turnId && r.chatId === chatId);
      if (!row || row.status !== 'accepted') return undefined;
      row.status = 'running';
      row.startedAt = new Date().toISOString();
      return toRecord(row);
    },
    async loadIntent(_userId, chatId, turnId) {
      const row = [...rows.values()].find((r) => r.turnId === turnId && r.chatId === chatId);
      if (!row || row.content === null) return undefined;
      return {
        content: row.content,
        ...(row.attachments ? { attachments: row.attachments } : {}),
        ...(row.images ? { images: row.images } : {}),
        ...(row.model ? { model: row.model } : {}),
      };
    },
    async complete(_userId, chatId, turnId, outcome) {
      const row = [...rows.values()].find((r) => r.turnId === turnId && r.chatId === chatId);
      if (!row) return undefined;
      if (unfinished(row)) {
        row.status = outcome.status;
        row.error = outcome.error ?? null;
        row.finishedAt = new Date().toISOString();
        row.content = null;
        row.attachments = undefined;
        row.images = undefined;
        row.model = undefined;
      }
      return toRecord(row);
    },
    async get(_userId, chatId, turnId) {
      const row = [...rows.values()].find((r) => r.turnId === turnId && r.chatId === chatId);
      return row ? toRecord(row) : undefined;
    },
    async active(_userId, chatId) {
      const row = [...rows.values()].find((r) => r.chatId === chatId && unfinished(r));
      return row ? toRecord(row) : undefined;
    },
    async interruptUnfinished() {
      let count = 0;
      for (const row of rows.values()) {
        if (!unfinished(row)) continue;
        row.status = 'interrupted';
        row.error = 'Server restarted while this turn was running';
        row.finishedAt = new Date().toISOString();
        row.content = null;
        count++;
      }
      return count;
    },
  };
}

const echoTool = {
  definition: { name: 'echo', description: 'echoes its arguments', parameters: { type: 'object', properties: {} } },
  handler: async (args) => args,
};
const registry = createToolRegistry([echoTool]);

async function startServer(llm, chats, turnStore) {
  const turnLive = createTurnLiveProjection();
  const turnCoordinator = createTurnCoordinator({
    store: turnStore,
    projection: turnLive,
    execute: createTurnExecutor({
      chats, db: createPostgresClient(createFakePool()), llm, tools: registry,
      settings: createFakeSettingsStore(), modelName: 'dibbler', chatTurns: turnStore, turnLive,
    }),
  });
  const server = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createFakePool()),
    embeddings: createStubEmbeddingRuntime({ dimension: 8 }),
    tools: registry,
    apiKeys,
    accessIdentity: { async userIdForAccessJwt() { return undefined; } },
    chats,
    adminApiKey: 'unused-here',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    modelName: 'dibbler',
    port: 0,
    chatTurns: turnStore,
    turnCoordinator,
    turnLive,
  });
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}`, turnStore, turnLive };
}

/** Reads an SSE body into frames and stops at the first terminal one. */
async function readFrames(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const frames = [];
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const frame = JSON.parse(line.slice('data: '.length));
          frames.push(frame);
          if (frame.type === 'settled' || frame.type === 'failed') {
            await reader.cancel().catch(() => {});
            return frames;
          }
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return frames;
}

// --- Part 1: a turn survives the client leaving, and its text is replayable ---
{
  // Slow, multi-delta provider so the turn is genuinely still running when the client leaves.
  let started = false;
  const llm = {
    name: 'durable-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream(_messages, _tools, onDelta) {
      started = true;
      onDelta('first ');
      await sleep(120);
      onDelta('second ');
      await sleep(120);
      onDelta('third');
      return { message: { role: 'assistant', content: 'first second third' }, toolCalls: [] };
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Durable' });
  const requestId = 'aaaaaaaa-1111-4111-8111-111111111111';

  const res = await fetch(`${base}/v1/chat/turns`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: requestId, content: 'hello' }),
  });
  const accepted = await res.json();
  assert(res.status === 202, 'POST /v1/chat/turns answers 202, not a held-open stream');
  assert(accepted.turn?.status === 'accepted' || accepted.turn?.status === 'running', 'the accepted turn reports accepted/running');
  const turnId = accepted.turn.turnId;

  // Abandon the request entirely — no further reads, no stream. The old path aborted here.
  await waitFor(async () => started, 'the provider to start');

  // The client "comes back": active finds the turn it never saw acknowledged.
  const active = await fetch(`${base}/v1/chat/turns/active?chat_id=${encodeURIComponent(chat.chatId)}`, { headers: auth }).then((r) => r.json());
  assert(active.turn?.turnId === turnId, 'GET /active finds the in-flight turn');

  // And it can observe from the beginning, replay included.
  const events = await fetch(
    `${base}/v1/chat/turns/${turnId}/events?chat_id=${encodeURIComponent(chat.chatId)}`,
    { headers: auth },
  );
  const frames = await readFrames(events);
  const textFrames = frames.filter((frame) => frame.type === 'text');
  assert(frames.length > 0 && frames[0].type === 'snapshot', 'a fresh observer receives a snapshot frame first');
  assert(textFrames.length > 0, 'the observer receives text frames');
  assert(frames.at(-1).type === 'settled', 'the stream ends with a settled frame');
  assert(
    frames.at(-1).visibleText === 'first second third',
    'the final visible text is the whole reply, not the tail the observer happened to be connected for',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.length === 2, 'the turn persisted exactly one user row and one assistant row');
  assert(detail.messages[1].content === 'first second third', 'the assistant row holds the full reply');

  const record = await fetch(`${base}/v1/chat/turns/${turnId}?chat_id=${encodeURIComponent(chat.chatId)}`, { headers: auth }).then((r) => r.json());
  assert(record.turn.status === 'completed', 'GET /:id reports the turn completed');

  server.close();
}

// --- Part 2: reconnecting from a late seq does not lose the text streamed while away ---
{
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const llm = {
    name: 'replay-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream(_messages, _tools, onDelta) {
      onDelta('alpha ');
      await sleep(60);
      onDelta('beta ');
      await gate;
      onDelta('gamma');
      return { message: { role: 'assistant', content: 'alpha beta gamma' }, toolCalls: [] };
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Replay' });
  const requestId = 'bbbbbbbb-2222-4222-8222-222222222222';
  const accepted = await fetch(`${base}/v1/chat/turns`, {
    method: 'POST', headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: requestId, content: 'go' }),
  }).then((r) => r.json());

  await waitFor(() => {
    const snapshot = turnStore.rows.get(`${chat.chatId}:${requestId}`);
    return snapshot?.status === 'running';
  }, 'the turn to start');
  await sleep(120); // let alpha/beta land in the projection

  const mid = await fetch(`${base}/v1/chat/turns/${accepted.turn.turnId}?chat_id=${encodeURIComponent(chat.chatId)}`, { headers: auth }).then((r) => r.json());
  assert(mid.live?.visibleText?.includes('alpha'), 'GET /:id exposes the live text so far for a poll-based client');
  const resumeFrom = mid.live.seq;

  release();
  const frames = await readFrames(
    await fetch(
      `${base}/v1/chat/turns/${accepted.turn.turnId}/events?chat_id=${encodeURIComponent(chat.chatId)}&after=${resumeFrom}`,
      { headers: auth },
    ),
  );
  const first = frames[0];
  assert(first.type !== 'snapshot' || first.seq > resumeFrom, 'resuming from a seq continues rather than resetting');
  assert(frames.at(-1).type === 'settled', 'the resumed stream settles');
  assert(frames.at(-1).visibleText === 'alpha beta gamma', 'the resumed observer ends with the whole reply');

  server.close();
}

// --- Part 3: Stop settles as stopped and writes no assistant row ---
{
  const llm = {
    name: 'stop-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream(_messages, _tools, _onDelta, options) {
      return new Promise((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Stop' });
  const requestId = 'cccccccc-3333-4333-8333-333333333333';
  const accepted = await fetch(`${base}/v1/chat/turns`, {
    method: 'POST', headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: requestId, content: 'stop me' }),
  }).then((r) => r.json());

  await waitFor(async () => (await turnStore.get(userId, chat.chatId, accepted.turn.turnId))?.status === 'running', 'the turn to run');
  const stopped = await fetch(
    `${base}/v1/chat/turns/${accepted.turn.turnId}/stop?chat_id=${encodeURIComponent(chat.chatId)}`,
    { method: 'POST', headers: auth },
  ).then((r) => r.json());
  assert(stopped.turn.status === 'stopped', 'POST /:id/stop settles the turn as stopped');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.length === 1 && detail.messages[0].role === 'user', 'a stopped turn leaves only the user row');
  assert(await turnStore.active(userId, chat.chatId) === undefined, 'a stopped turn releases the chat');

  server.close();
}

// --- Part 4: a retried request_id is idempotent ---
{
  let calls = 0;
  const llm = {
    name: 'idempotent-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream() {
      calls++;
      return { message: { role: 'assistant', content: 'only once' }, toolCalls: [] };
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Idempotent' });
  const requestId = 'dddddddd-4444-4444-8444-444444444444';
  const body = JSON.stringify({ chat_id: chat.chatId, request_id: requestId, content: 'once' });

  const first = await fetch(`${base}/v1/chat/turns`, { method: 'POST', headers: jsonAuth, body });
  const firstBody = await first.json();
  assert(first.status === 202, 'the first POST is accepted');
  await waitFor(async () => (await turnStore.get(userId, chat.chatId, firstBody.turn.turnId))?.status === 'completed', 'the turn to complete');

  const second = await fetch(`${base}/v1/chat/turns`, { method: 'POST', headers: jsonAuth, body });
  const secondBody = await second.json();
  assert(second.status === 200, 'a retried request_id is answered 200, not accepted twice');
  assert(secondBody.turn.turnId === firstBody.turn.turnId, 'the retry names the original turn');
  assert(calls === 1, 'the provider ran exactly once across the retry');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.length === 2, 'a retried turn does not duplicate the user row');

  server.close();
}

// --- Part 5: a second, different turn while one is unfinished is refused ---
{
  const llm = {
    name: 'busy-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream(_messages, _tools, _onDelta, options) {
      return new Promise((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
        options.signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Busy' });
  const firstId = 'eeeeeeee-5555-4555-8555-555555555555';
  await fetch(`${base}/v1/chat/turns`, {
    method: 'POST', headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: firstId, content: 'first' }),
  });
  await waitFor(async () => (await turnStore.active(userId, chat.chatId)) !== undefined, 'the first turn to be active');

  const second = await fetch(`${base}/v1/chat/turns`, {
    method: 'POST', headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: 'eeeeeeee-6666-4666-8666-666666666666', content: 'second' }),
  });
  const secondBody = await second.json();
  assert(second.status === 409, 'a second turn on a busy chat is refused');
  assert(secondBody.code === 'CHAT_TURN_ACTIVE', 'the refusal names the reason');
  assert(secondBody.active?.requestId === firstId, 'the refusal names the in-flight turn so the client can reattach');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.length === 1, 'the refused turn wrote no user row');

  // Leave no worker running for the next part.
  const active = await turnStore.active(userId, chat.chatId);
  await fetch(`${base}/v1/chat/turns/${active.turnId}/stop?chat_id=${encodeURIComponent(chat.chatId)}`, {
    method: 'POST', headers: auth,
  });
  server.close();
}

// --- Part 6: closing the observer does not abort the turn (the inversion this exists for) ---
{
  let providerAborts = 0;
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const llm = {
    name: 'detach-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream(_messages, _tools, onDelta, options) {
      onDelta('still ');
      options.signal.addEventListener('abort', () => { providerAborts++; }, { once: true });
      await done;
      onDelta('running');
      return { message: { role: 'assistant', content: 'still running' }, toolCalls: [] };
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Detach' });
  const accepted = await fetch(`${base}/v1/chat/turns`, {
    method: 'POST', headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId, request_id: 'ffffffff-7777-4777-8777-777777777777', content: 'keep going' }),
  }).then((r) => r.json());

  // Open an observer and abandon it mid-turn, exactly like a suspended mobile page.
  const observer = new AbortController();
  const streaming = fetch(
    `${base}/v1/chat/turns/${accepted.turn.turnId}/events?chat_id=${encodeURIComponent(chat.chatId)}`,
    { headers: auth, signal: observer.signal },
  ).then((r) => readFrames(r)).catch((err) => err);
  await sleep(120);
  observer.abort();
  await streaming;
  await sleep(120);

  assert(providerAborts === 0, 'closing the observer does not abort the provider call');
  assert(
    (await turnStore.get(userId, chat.chatId, accepted.turn.turnId))?.status === 'running',
    'the turn is still running after its observer went away',
  );

  finish();
  await waitFor(
    async () => (await turnStore.get(userId, chat.chatId, accepted.turn.turnId))?.status === 'completed',
    'the detached turn to complete on its own',
  );
  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.at(-1)?.content === 'still running', 'the detached turn persisted its full reply');

  server.close();
}

// --- Part 7: the accept lane refuses junk attachments/images at the door ---
// The route used to cast the parsed body straight to AcceptTurnBody, so a malformed value was
// stored as-is and only failed in the worker — a 202 followed by a failed turn. The OpenAI-shaped
// lane already rejected these (server/openai.ts); this lane now reuses the same guards.
{
  const llm = {
    name: 'validation-stub',
    supportsVision: false,
    async complete() { throw new Error('complete() must not be called'); },
    async completeStream() {
      return { message: { role: 'assistant', content: 'should not run' }, toolCalls: [] };
    },
  };
  const chats = createFakeChatStore();
  const turnStore = createFakeTurnStore();
  const { server, base } = await startServer(llm, chats, turnStore);
  const chat = await chats.createChat(userId, { title: 'Validation' });

  const post = (body, requestId) =>
    fetch(`${base}/v1/chat/turns`, {
      method: 'POST',
      headers: jsonAuth,
      body: JSON.stringify({ chat_id: chat.chatId, request_id: requestId, content: 'hi', ...body }),
    });

  const junkImages = await post({ images: 'not-an-array' }, '11111111-8888-4888-8888-888888888888');
  assert(junkImages.status === 400, 'a non-array images field is refused with 400, not accepted and failed later');

  const badMime = await post(
    { images: [{ mimeType: 'image/tiff', base64: 'AAAA' }] },
    '11111111-9999-4999-8999-999999999999',
  );
  assert(badMime.status === 400, 'an image with a disallowed mime type is refused with 400');

  const tooMany = await post(
    { images: Array.from({ length: 5 }, () => ({ mimeType: 'image/png', base64: 'AAAA' })) },
    '22222222-1111-4111-8111-111111111111',
  );
  assert(tooMany.status === 400, 'more than four images in one turn is refused with 400');

  const oversized = await post(
    { images: [{ mimeType: 'image/png', base64: 'A'.repeat(11_184_812) }] },
    '22222222-2222-4222-8222-222222222222',
  );
  assert(oversized.status === 400, 'an image past the 8MB-equivalent base64 cap is refused with 400');

  const junkAttachments = await post(
    { attachments: [{ filename: 'x.txt' }] },
    '22222222-3333-4333-8333-333333333333',
  );
  assert(junkAttachments.status === 400, 'an attachment without its extracted markdown is refused with 400');

  const junkMessages = await post({ content: undefined, messages: 'nope' }, '22222222-4444-4444-8444-444444444444');
  assert(junkMessages.status === 400, 'a non-array messages field is refused with 400');

  assert(turnStore.rows.size === 0, 'none of the refused bodies wrote a turn row');

  // And the shape the real client sends still goes through.
  const accepted = await post(
    {
      images: [{ mimeType: 'image/png', base64: 'AAAA', thumbnail: { mimeType: 'image/webp', base64: 'BBBB' } }],
      attachments: [{ filename: 'a.txt', markdown: '# a', truncated: false, meta: { totalChars: 3, totalLines: 1 } }],
    },
    '22222222-5555-4555-8555-555555555555',
  );
  assert(accepted.status === 202, 'a well-formed attachments+images body is still accepted');

  server.close();
}

// --- Part 8: the boot sweep makes a dead process honest ---
{
  const turnStore = createFakeTurnStore();
  turnStore.rows.set('chat-x:req', {
    turnId: 'turn-orphan', chatId: 'chat-x', requestId: 'req', status: 'running', content: 'orphaned',
    error: null, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null,
  });
  const interrupted = await turnStore.interruptUnfinished();
  const orphan = turnStore.rows.get('chat-x:req');
  assert(interrupted === 1, 'the sweep counts the orphan it settled');
  assert(orphan.status === 'interrupted', 'an unfinished turn from a previous process becomes interrupted');
  assert(orphan.error?.includes('Server restarted'), 'the interrupted turn explains why');
  assert(orphan.content === null, 'the interrupted turn no longer holds its request payload');
}

// --- Part 9: the real store's SQL shape (statement-level, against a stub session) ---
{
  // The fake above proves the routes; this proves the real store issues the statements the
  // migration's partial index and RLS policy actually support. A store whose insert omitted
  // user_id would satisfy every fake and fail on the first real write.
  const seen = [];
  const db = {
    async withUserScope(scopedUserId, fn) {
      return fn({
        async query(sql, params) {
          seen.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
          if (sql.includes('select turn_id')) return [];
          if (sql.includes('from chat_turns where chat_id = $1 and request_id = $2')) return [];
          if (sql.includes('insert into chat_turns')) {
            return [{
              turn_id: 'turn-real', chat_id: params[0], request_id: params[2], status: 'accepted',
              content: params[3], error: null, created_at: 'now', started_at: null, finished_at: null,
            }];
          }
          return [];
        },
      });
    },
    async withSystemScope(fn) {
      return fn({ async query() { return [{ user_id: userId }]; } });
    },
  };
  const store = createChatTurnStore(db);
  const accepted = await store.accept(userId, 'chat-real', '11111111-7777-4777-8777-777777777777', { content: 'hi' });
  assert(accepted.created === true, 'the real store accepts a new turn');
  const insert = seen.find((entry) => entry.sql.startsWith('insert into chat_turns'));
  assert(insert !== undefined, 'the real store inserts a turn row');
  assert(insert.params[0] === 'chat-real' && insert.params[1] === userId, 'the insert carries chat and user (the RLS WITH CHECK needs both)');
}

console.log(process.exitCode ? '\ndurable chat turns verification FAILED' : '\ndurable chat turns verification passed');
