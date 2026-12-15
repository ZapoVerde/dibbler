// Proves LLM regeneration of a persisted assistant reply end to end: the swipe route's
// `regenerate` direction and `next`-at-the-newest fallthrough both ask the model for another answer
// and store it as a new preserved variant, over plain JSON or live SSE, and every failure or Stop
// path leaves the previously active variant untouched.
//
// httpServer.ts is driven for real over HTTP; the LlmProvider and the chat store are fakes standing
// in for the network/Postgres, the same way verify-chat-stream.mjs does. The store fake keeps each
// message's variants so "the original is preserved as swipe #0" is assertable directly, not just
// inferred from the active copy. No network beyond loopback.

import { createApiKeyStore } from '../dist/server/apiKeyStore.js';
import { createStubEmbeddingRuntime } from '@dibbler/orchestrator/embeddings-stub';
import { startHttpServer } from '../dist/server/httpServer.js';
import { createStubEmbeddingProvider } from '../dist/io/embeddings/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, description, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${description}`);
}

// Only the query shapes the persisted-chat path actually makes: memory injection (empty is a
// legitimate answer here) on every prepared turn, and the gate's call log if a profile override
// ever built a gated provider (none of these tests configure one).
function createFakePool() {
  return {
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }
          if (sql.includes('select content from workspace_memory') || sql.includes('select content from chat_memory_entries')) {
            return { rows: [] };
          }
          if (sql.includes('insert into llm_calls')) return { rows: [] };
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
  return {
    async list() {
      return [];
    },
    async set() {},
    async resolve() {
      return undefined;
    },
  };
}

// ChatSessionStore fake with real variant semantics (io/chatMessageVariants.ts's shape): the row's
// content/reasoning mirror the active variant, the first recordSwipe stashes the prior pair as #0,
// and later calls append. `updates`/`appends`/`recordSwipeCalls` make "no title, no user row, one
// variant write" assertable; `variantsOf` exposes the preserved copies a getChat caller can't see.
function createFakeChatStore() {
  const sessions = new Map();
  const messagesByChat = new Map();
  const updates = [];
  const appends = [];
  const recordSwipeCalls = [];
  let counter = 0;
  const newId = (prefix) => `${prefix}-${++counter}`;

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
  const findMessage = (chatId, messageId) =>
    (messagesByChat.get(chatId) ?? []).find((m) => m.messageId === messageId);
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
    updates,
    appends,
    recordSwipeCalls,
    async createChat(chatUserId, init = {}) {
      const chatId = newId('chat');
      const row = {
        chatId,
        userId: chatUserId,
        title: init.title ?? 'New chat',
        folderId: null,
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
    async getChat(chatUserId, chatId) {
      const row = sessions.get(chatId);
      if (!row || row.userId !== chatUserId) return undefined;
      return { session: row, messages: (messagesByChat.get(chatId) ?? []).map(shape) };
    },
    async updateChat(chatUserId, chatId, patch) {
      updates.push({ chatId, patch });
      const row = sessions.get(chatId);
      if (!row || row.userId !== chatUserId) return undefined;
      if (patch.title !== undefined) row.title = patch.title;
      if (patch.canvasNoteId !== undefined) row.canvasNoteId = patch.canvasNoteId;
      row.updatedAt = new Date().toISOString();
      return row;
    },
    async appendMessages(chatUserId, chatId, messages) {
      appends.push({ chatId, messages });
      const arr = messagesByChat.get(chatId) ?? [];
      for (const m of messages) {
        arr.push({
          messageId: newId('msg'),
          role: m.role,
          content: m.content,
          reasoning: m.reasoning,
          createdAt: ++counter,
          variants: [],
          activeSwipeId: null,
        });
      }
      messagesByChat.set(chatId, arr);
    },
    async recordSwipe(chatUserId, chatId, messageId, newContent, reasoning) {
      recordSwipeCalls.push({ chatId, messageId, newContent, reasoning });
      const message = findMessage(chatId, messageId);
      if (!message) return undefined;
      applyVariant(message, newContent, reasoning);
      return shape(message);
    },
    async cycleSwipe(chatUserId, chatId, messageId, direction) {
      const message = findMessage(chatId, messageId);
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
    async editMessageContent(chatUserId, chatId, messageId, newContent) {
      const message = findMessage(chatId, messageId);
      if (!message) return undefined;
      if (message.content === newContent) return shape(message);
      applyVariant(message, newContent, undefined);
      return shape(message);
    },
    async forkChat() {
      return undefined;
    },
    async deleteMessage(chatUserId, chatId, messageId) {
      const arr = messagesByChat.get(chatId) ?? [];
      const idx = arr.findIndex((m) => m.messageId === messageId);
      if (idx === -1) return false;
      arr.splice(idx, 1);
      return true;
    },
    async truncateMessagesFrom() {
      return false;
    },
    async archiveChat() {
      return undefined;
    },
    async pruneExpiredThumbnails() {
      return 0;
    },
    async listChats() {
      return [];
    },
    async listFolders() {
      return [];
    },
    async createFolder() {
      return undefined;
    },
    async updateFolder() {
      return undefined;
    },
    async deleteFolder() {
      return false;
    },
    /** The preserved copies, including swipe #0 (which no client-facing shape exposes). */
    variantsOf(chatId, messageId) {
      return findMessage(chatId, messageId)?.variants ?? [];
    },
  };
}

// Same helpers verify-chat-stream.mjs uses: every block must be a data: frame, and a bare write
// fails the suite rather than slipping through as a pass.
function parseSse(text) {
  const frames = [];
  let done = 0;
  for (const block of text.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    if (trimmed === 'data: [DONE]') {
      done++;
      continue;
    }
    if (!trimmed.startsWith('data: ')) throw new Error(`unexpected SSE block: ${JSON.stringify(trimmed)}`);
    frames.push(JSON.parse(trimmed.slice('data: '.length)));
  }
  return { frames, done };
}

function contentDeltas(frames) {
  return frames.flatMap((f) => (typeof f.choices?.[0]?.delta?.content === 'string' ? [f.choices[0].delta.content] : []));
}

function reasoningDeltas(frames) {
  return frames.flatMap((f) =>
    typeof f.choices?.[0]?.delta?.reasoning_content === 'string' ? [f.choices[0].delta.reasoning_content] : [],
  );
}

async function startServer(llm, chats) {
  const server = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(createFakePool()),
    embeddings: createStubEmbeddingRuntime({ dimension: 8 }),
    tools: createToolRegistry([]),
    apiKeys,
    accessIdentity: {
      async userIdForAccessJwt() {
        return undefined;
      },
    },
    chats,
    adminApiKey: 'unused-here',
    credentials: createFakeCredentialStore(),
    settings: createFakeSettingsStore(),
    llmProfiles: {},
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function seedChat(chats, messages, init = {}) {
  const chat = await chats.createChat(userId, init);
  await chats.appendMessages(userId, chat.chatId, messages);
  const rows = (await chats.getChat(userId, chat.chatId)).messages;
  // Seeding is not the behavior under test: start the write counters at zero so "no user row",
  // "no title/focus write" and "one variant write" describe the regeneration only.
  chats.appends.length = 0;
  chats.updates.length = 0;
  chats.recordSwipeCalls.length = 0;
  return { chat, rows };
}

function swipeUrl(base, chatId, messageId) {
  return `${base}/v1/chats/${chatId}/messages/${messageId}/swipe`;
}

async function swipe(base, chatId, messageId, body) {
  const res = await fetch(swipeUrl(base, chatId, messageId), {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify(body),
  });
  return { res, body: await res.json() };
}

// --- Part 1: streaming regeneration — frames, new active variant, no user row, no title ---
{
  const seen = [];
  let streamCalls = 0;
  let completeCalls = 0;
  const llm = {
    name: 'regenerate-stream-stub',
    supportsVision: false,
    async complete() {
      // Only the `next`-at-newest case below takes this path; snapshots make it provable that the
      // streaming regeneration never fell back to it.
      completeCalls++;
      return { message: { role: 'assistant', content: 'next answer' }, toolCalls: [], reasoning: 'next thought' };
    },
    async completeStream(messages, _tools, onDelta, options, onReasoningDelta) {
      streamCalls++;
      // Snapshot: loop.ts keeps appending rounds to the array it passed in, so the objects seen
      // here would otherwise include the reply this turn produced.
      seen.push(messages.map((m) => ({ ...m })));
      // A Stop during this provider's wait must reach it, not just be abandoned.
      if (options.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      onDelta('new ');
      onDelta('answer');
      onReasoningDelta?.('fresh thought');
      return { message: { role: 'assistant', content: 'new answer' }, toolCalls: [], reasoning: 'fresh thought' };
    },
  };

  const chats = createFakeChatStore();
  const { chat, rows } = await seedChat(chats, [
    { role: 'user', content: 'the question' },
    { role: 'assistant', content: 'old answer', reasoning: 'old reasoning' },
  ]);
  const target = rows[1];
  const { server, base } = await startServer(llm, chats);

  const res = await fetch(swipeUrl(base, chat.chatId, target.messageId), {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ direction: 'regenerate', stream: true }),
  });
  const text = await res.text();
  const { frames, done } = parseSse(text);

  assert(
    res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/event-stream'),
    'a streaming regeneration answers 200 text/event-stream',
  );
  const kinds = frames.map((f) => {
    if (f.dibbler_discard) return 'discard';
    if (f.dibbler_error) return 'error';
    if (f.choices?.[0]?.finish_reason === 'stop') return 'finish';
    const delta = f.choices?.[0]?.delta ?? {};
    if (delta.role === 'assistant') return 'role';
    if (typeof delta.reasoning_content === 'string') return `reasoning:${delta.reasoning_content}`;
    if (typeof delta.content === 'string') return `text:${delta.content}`;
    return 'unknown';
  });
  assert(
    JSON.stringify(kinds) ===
      JSON.stringify(['role', 'text:new ', 'text:answer', 'reasoning:fresh thought', 'finish']),
    'the stream is role, live text, live reasoning, finish — and no discard for a no-tool reply',
  );
  assert(done === 1 && text.trimEnd().endsWith('data: [DONE]'), 'the streamed regeneration ends with [DONE]');
  assert(
    frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 1,
    'the streamed regeneration ends with exactly one finish_reason:stop chunk',
  );
  assert(
    streamCalls === 1 && completeCalls === 0 && seen[0].at(-1)?.role === 'user' && seen[0].at(-1)?.content === 'the question',
    'the streaming regeneration used completeStream, with the existing user message as the last turn',
  );
  assert(
    !seen[0].some((m) => m.role === 'assistant'),
    'the reply being regenerated is not replayed to the model as history',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  const reply = detail.messages[1];
  assert(detail.messages.length === 2, 'streamed regeneration writes no new message row');
  assert(chats.appends.length === 0, 'no user (or any) message row was appended during regeneration');
  assert(
    reply.content === 'new answer' && reply.reasoning === 'fresh thought',
    'the message row now mirrors the regenerated reply and its reasoning',
  );
  assert(
    reply.swipes?.index === 1 && reply.swipes?.count === 2,
    'the regenerated reply is the second (active) variant of the same message',
  );
  const variants = chats.variantsOf(chat.chatId, target.messageId);
  assert(
    variants.length === 2 &&
      variants[0].content === 'old answer' &&
      variants[0].reasoning === 'old reasoning' &&
      variants[1].content === 'new answer',
    'the previous reply and its reasoning are preserved as swipe #0',
  );
  assert(
    chats.updates.length === 0 && detail.session.title === 'New chat',
    'regeneration generates no title and writes nothing else on the session',
  );

  const httpDetail = await (await fetch(`${base}/v1/chats/${chat.chatId}`, { headers: auth })).json();
  assert(
    httpDetail.messages[1].content === 'new answer' &&
      httpDetail.messages[1].reasoning === 'fresh thought' &&
      httpDetail.messages[1].swipes.index === 1 &&
      httpDetail.messages[1].swipes.count === 2,
    'GET /v1/chats/:id reports the regenerated content, reasoning and swipe metadata',
  );

  // --- Part 2: prev/next still cycle stored variants without an LLM call ---
  const prev = await swipe(base, chat.chatId, target.messageId, { direction: 'prev' });
  assert(
    prev.res.status === 200 && prev.body.message.content === 'old answer' && prev.body.message.reasoning === 'old reasoning',
    'prev returns the preserved original variant and its reasoning without asking the model',
  );
  assert(prev.body.message.swipes.index === 0 && prev.body.message.swipes.count === 2, 'prev moves the active index back to #0');
  const atFirst = await swipe(base, chat.chatId, target.messageId, { direction: 'prev' });
  assert(
    atFirst.res.status === 200 && atFirst.body.status === 'no_earlier_swipe',
    'prev at the first variant is still no_earlier_swipe',
  );
  const next = await swipe(base, chat.chatId, target.messageId, { direction: 'next' });
  assert(
    next.res.status === 200 && next.body.message.content === 'new answer' && next.body.message.swipes.index === 1,
    'next moves forward to the stored regenerated variant',
  );
  assert(streamCalls === 1, 'neither prev nor next called the provider');

  // --- Part 3: a body without stream:true is a plain JSON response, and `next` at the newest
  // variant regenerates rather than answering needs_regenerate ---
  const nextAtNewest = await swipe(base, chat.chatId, target.messageId, { direction: 'next' });
  assert(
    nextAtNewest.res.status === 200 &&
      nextAtNewest.body.message !== undefined &&
      nextAtNewest.body.status === undefined,
    'next at the newest variant regenerates instead of returning needs_regenerate',
  );
  assert(
    completeCalls === 1 &&
      nextAtNewest.body.message.content === 'next answer' &&
      nextAtNewest.body.message.swipes.index === 2 &&
      nextAtNewest.body.message.swipes.count === 3,
    'that regeneration appended a third variant and made it active',
  );

  server.close();
}

// --- Part 4: non-streaming regeneration — 200 { message }, same variant semantics ---
{
  let completeCalls = 0;
  let streamCalls = 0;
  const llm = {
    name: 'regenerate-blocking-stub',
    supportsVision: false,
    async complete() {
      completeCalls++;
      return { message: { role: 'assistant', content: 'replacement answer' }, toolCalls: [], reasoning: 'replacement thought' };
    },
    async completeStream() {
      streamCalls++;
      throw new Error('a non-streaming regeneration must not use completeStream');
    },
  };

  const chats = createFakeChatStore();
  const { chat, rows } = await seedChat(chats, [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'a' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
  ]);
  const target = rows[3];
  const { server, base } = await startServer(llm, chats);

  const { res, body } = await swipe(base, chat.chatId, target.messageId, { direction: 'regenerate' });
  assert(res.status === 200 && body.message !== undefined, 'non-streaming regeneration answers 200 { message }');
  assert(
    completeCalls === 1 && streamCalls === 0,
    'a non-streaming regeneration uses the provider\'s regular complete() once',
  );
  assert(
    body.message.content === 'replacement answer' &&
      body.message.reasoning === 'replacement thought' &&
      body.message.swipes.index === 1 &&
      body.message.swipes.count === 2,
    'the response message is the new active variant with the provider\'s reasoning',
  );
  const variants = chats.variantsOf(chat.chatId, target.messageId);
  assert(
    variants[0].content === 'a2' && variants[1].content === 'replacement answer',
    'the original reply is preserved as swipe #0 in the non-streaming path too',
  );
  assert(chats.appends.length === 0, 'non-streaming regeneration still writes no user row');
  assert(chats.updates.length === 0, 'non-streaming regeneration writes no title');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 4 && detail.messages[2].content === 'q2',
    'regeneration leaves the rest of the conversation untouched',
  );

  server.close();
}

// --- Part 5: the route's guards — no model call for a target that isn't the tail, an unknown id,
// or a conversation shape with nothing to regenerate ---
{
  let providerCalls = 0;
  const llm = {
    name: 'guard-stub',
    supportsVision: false,
    async complete() {
      providerCalls++;
      return { message: { role: 'assistant', content: 'should never be used' }, toolCalls: [] };
    },
    async completeStream() {
      providerCalls++;
      throw new Error('should never be used');
    },
  };

  const chats = createFakeChatStore();
  const { chat, rows } = await seedChat(chats, [
    { role: 'user', content: 'q1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
  ]);
  const { server, base } = await startServer(llm, chats);

  const nonLast = await swipe(base, chat.chatId, rows[1].messageId, { direction: 'regenerate' });
  assert(nonLast.res.status === 404, 'regenerate on a non-last assistant reply returns 404');

  const unknown = await swipe(base, chat.chatId, 'no-such-message-id', { direction: 'regenerate' });
  assert(unknown.res.status === 404, 'regenerate for an unknown message id returns 404');

  // A stopped/failed turn's shape: the assistant reply is followed by a user row, so it is no
  // longer the conversation's tail.
  const trailingChat = await chats.createChat(userId, {});
  await chats.appendMessages(userId, trailingChat.chatId, [
    { role: 'user', content: 'question' },
    { role: 'assistant', content: 'answer' },
  ]);
  const trailingRows = (await chats.getChat(userId, trailingChat.chatId)).messages;
  await chats.appendMessages(userId, trailingChat.chatId, [{ role: 'user', content: 'retry' }]);
  const trailing = await swipe(base, trailingChat.chatId, trailingRows[1].messageId, { direction: 'regenerate' });
  assert(trailing.res.status === 404, 'regenerate on a reply followed by a trailing user row returns 404');

  // An assistant row with nothing before it has no prompt.
  const orphanChat = await chats.createChat(userId, {});
  await chats.appendMessages(userId, orphanChat.chatId, [{ role: 'assistant', content: 'orphan' }]);
  const orphanRows = (await chats.getChat(userId, orphanChat.chatId)).messages;
  const orphan = await swipe(base, orphanChat.chatId, orphanRows[0].messageId, { direction: 'regenerate' });
  assert(orphan.res.status === 409, 'regenerate with no history before the reply answers 409');

  // Two assistant rows in a row: history exists, but not a user prompt.
  const oddChat = await chats.createChat(userId, {});
  await chats.appendMessages(userId, oddChat.chatId, [
    { role: 'assistant', content: 'first' },
    { role: 'assistant', content: 'second' },
  ]);
  const oddRows = (await chats.getChat(userId, oddChat.chatId)).messages;
  const odd = await swipe(base, oddChat.chatId, oddRows[1].messageId, { direction: 'regenerate' });
  assert(odd.res.status === 409, 'regenerate when the preceding history does not end in a user message answers 409');

  assert(providerCalls === 0, 'none of the rejected regenerations reached the provider');
  assert(
    chats.variantsOf(orphanChat.chatId, orphanRows[0].messageId).length === 0 &&
      chats.variantsOf(oddChat.chatId, oddRows[1].messageId).length === 0 &&
      chats.variantsOf(trailingChat.chatId, trailingRows[1].messageId).length === 0 &&
      chats.variantsOf(chat.chatId, rows[1].messageId).length === 0,
    'none of the rejected regenerations minted a variant',
  );

  server.close();
}

// --- Part 6: Stop during regeneration — before any delta it is 499, after deltas it is an
// aborted:true frame; neither mints a variant or changes the active content ---
{
  for (const midStream of [false, true]) {
    let providerStarted = false;
    let providerAborts = 0;
    const llm = {
      name: midStream ? 'abort-mid-stream-stub' : 'abort-before-delta-stub',
      supportsVision: false,
      async complete() {
        throw new Error('complete() should not be called when the provider offers completeStream');
      },
      async completeStream(_messages, _tools, onDelta, options) {
        providerStarted = true;
        if (midStream) onDelta('half an answer');
        return new Promise((_resolve, reject) => {
          const onAbort = () => {
            providerAborts++;
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          };
          if (options.signal.aborted) onAbort();
          else options.signal.addEventListener('abort', onAbort, { once: true });
        });
      },
    };

    const chats = createFakeChatStore();
    const { chat, rows } = await seedChat(chats, [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'old answer', reasoning: 'old reasoning' },
    ]);
    const target = rows[1];
    const { server, base } = await startServer(llm, chats);

    const pending = fetch(swipeUrl(base, chat.chatId, target.messageId), {
      method: 'POST',
      headers: jsonAuth,
      body: JSON.stringify({ direction: 'regenerate', stream: true }),
    });

    await waitFor(() => providerStarted, 'the regeneration to be in flight');
    const statusRes = await fetch(`${base}/v1/chat/status?chat_id=${encodeURIComponent(chat.chatId)}`, { headers: auth });
    assert((await statusRes.json()).active === true, 'GET /v1/chat/status reports a regeneration as an active turn');

    const abortRes = await fetch(`${base}/v1/chat/abort`, {
      method: 'POST',
      headers: jsonAuth,
      body: JSON.stringify({ chat_id: chat.chatId }),
    });
    assert(abortRes.status === 200, `POST /v1/chat/abort reaches a regeneration (${midStream ? 'mid-stream' : 'pre-delta'})`);

    const stoppedRes = await pending;
    if (midStream) {
      const { frames, done } = parseSse(await stoppedRes.text());
      const errorFrame = frames.find((f) => f.dibbler_error === true);
      assert(
        stoppedRes.status === 200 && errorFrame?.aborted === true && errorFrame?.message === 'Stopped',
        'a stop after deltas ends the SSE regeneration with a dibbler_error frame flagged aborted:true',
      );
      assert(
        done === 1 && frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 0,
        'the stopped stream is still terminated with [DONE] and sends no finish chunk',
      );
      assert(
        JSON.stringify(contentDeltas(frames)) === JSON.stringify(['half an answer']),
        'the text already streamed before the Stop stays on the wire',
      );
    } else {
      const body = await stoppedRes.json();
      assert(
        stoppedRes.status === 499 && body.error === 'stopped',
        'a stop before any delta answers 499 { error: stopped }',
      );
    }
    assert(providerAborts === 1, 'the provider itself saw the abort');

    const detail = await chats.getChat(userId, chat.chatId);
    const reply = detail.messages[1];
    assert(
      chats.recordSwipeCalls.length === 0 && reply.content === 'old answer' && reply.reasoning === 'old reasoning',
      'a stopped regeneration mints no variant and leaves the previously active content untouched',
    );
    assert(reply.swipes === undefined, 'a stopped regeneration leaves the message canonical');
    assert(chats.updates.length === 0, 'a stopped regeneration writes no title or canvas focus');
    assert(chats.appends.length === 0, 'a stopped regeneration writes no user row');

    await waitFor(
      async () => (await (await fetch(`${base}/v1/chat/status?chat_id=${encodeURIComponent(chat.chatId)}`, { headers: auth })).json()).active === false,
      'the stopped regeneration to unregister',
    );
    assert(true, 'the stopped regeneration unregisters its controller');

    server.close();
  }
}

// --- Part 7: a provider failure after deltas is an aborted:false error frame, and leaves the old
// variant active ---
{
  const llm = {
    name: 'regenerate-failure-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, onDelta) {
      onDelta('half a replacement');
      throw new Error('provider exploded mid-regeneration');
    },
  };

  const chats = createFakeChatStore();
  const { chat, rows } = await seedChat(chats, [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'old answer', reasoning: 'old reasoning' },
  ]);
  const target = rows[1];
  const { server, base } = await startServer(llm, chats);

  const res = await fetch(swipeUrl(base, chat.chatId, target.messageId), {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ direction: 'regenerate', stream: true }),
  });
  const { frames, done } = parseSse(await res.text());
  const errorFrame = frames.find((f) => f.dibbler_error === true);

  assert(res.status === 200, 'a failure after the first delta keeps the already-committed 200 SSE response');
  assert(
    errorFrame?.aborted === false && errorFrame?.message === 'provider exploded mid-regeneration',
    'the error frame carries aborted:false and the provider message',
  );
  assert(
    done === 1 && frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 0,
    'the failed regeneration is terminated without a finish chunk',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  const reply = detail.messages[1];
  assert(
    chats.recordSwipeCalls.length === 0 &&
      reply.content === 'old answer' &&
      reply.reasoning === 'old reasoning' &&
      reply.swipes === undefined,
    'a failed regeneration mints no variant and leaves the old content active',
  );
  assert(chats.updates.length === 0 && chats.appends.length === 0, 'a failed regeneration writes no title, focus or user row');

  server.close();
}

// --- Part 8: a second regeneration appends a third variant and still preserves the original ---
{
  let call = 0;
  const llm = {
    name: 'two-regenerations-stub',
    supportsVision: false,
    async complete() {
      call++;
      return {
        message: { role: 'assistant', content: `replacement ${call}` },
        toolCalls: [],
        reasoning: `thought ${call}`,
      };
    },
  };

  const chats = createFakeChatStore();
  const { chat, rows } = await seedChat(chats, [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'original', reasoning: 'original thought' },
  ]);
  const target = rows[1];
  const { server, base } = await startServer(llm, chats);

  const first = await swipe(base, chat.chatId, target.messageId, { direction: 'regenerate' });
  assert(
    first.res.status === 200 && first.body.message.swipes.index === 1 && first.body.message.swipes.count === 2,
    'the first regeneration makes the reply a two-variant message',
  );

  const second = await swipe(base, chat.chatId, target.messageId, { direction: 'regenerate' });
  assert(
    second.res.status === 200 &&
      second.body.message.content === 'replacement 2' &&
      second.body.message.reasoning === 'thought 2' &&
      second.body.message.swipes.index === 2 &&
      second.body.message.swipes.count === 3,
    'a second regeneration appends a third variant and makes it active',
  );

  const variants = chats.variantsOf(chat.chatId, target.messageId);
  assert(
    variants.length === 3 &&
      variants[0].content === 'original' &&
      variants[0].reasoning === 'original thought' &&
      variants[1].content === 'replacement 1',
    'the original reply and the first regeneration are both still preserved',
  );
  assert(
    chats.recordSwipeCalls.length === 2 && chats.appends.length === 0,
    'each regeneration is one variant write and no user row',
  );

  const prev = await swipe(base, chat.chatId, target.messageId, { direction: 'prev' });
  assert(
    prev.body.message.content === 'replacement 1' && prev.body.message.swipes.index === 1,
    'prev walks back through the regenerated variants in order',
  );

  server.close();
}

if (process.exitCode) {
  console.error('\nchat regeneration verification FAILED');
  process.exit(1);
}
console.log('\nchat regeneration verification passed');
