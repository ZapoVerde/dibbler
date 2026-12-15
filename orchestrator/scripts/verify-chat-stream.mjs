// Proves the live SSE surface of POST /v1/chat/completions end to end: the exact frame sequence a
// streaming provider produces (role, text, reasoning, discard, text, finish, [DONE]), the
// non-streaming provider fallback that still has to answer a stream:true request exactly once,
// Stop through POST /v1/chat/abort, GET /v1/chat/status' active flag, and a dropped client
// cancelling its own turn without persisting an assistant row.
//
// httpServer.ts is driven for real over HTTP; the LlmProvider and the chat store are fakes standing
// in for the network/Postgres, the same way verify-server.mjs does. No network beyond loopback.

import { createApiKeyStore } from '../dist/server/apiKeyStore.js';
import { createStubEmbeddingRuntime } from '@dibbler/orchestrator/embeddings-stub';
import { startHttpServer } from '../dist/server/httpServer.js';
import { createStubEmbeddingProvider } from '../dist/io/embeddings/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { composeRoutes } from '../dist/orchestrator/pluginRoutes.js';

const userId = '11111111-1111-1111-1111-111111111111';
const otherUserId = '22222222-2222-2222-2222-222222222222';
const apiKeys = createApiKeyStore(`good-key:${userId},other-key:${otherUserId}`);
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

// Same shape verify-server.mjs uses: only the query shapes the persisted-chat path actually makes.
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
    async resolve() {
      return undefined;
    },
    async set() {},
  };
}

// ChatSessionStore fake, minimal but honest about what the handler asks for. `events` records the
// store's writes alongside the provider's calls so ordering across the two is assertable.
// `options` lets one test make a specific write fail without changing anything else:
//   failAssistantAppend — appendMessages throws for an assistant row only (a DB failure after the
//     reply was already streamed)
//   failTitleUpdate / failFocusUpdate — updateChat throws for that patch shape (ancillary writes)
// `updates` records every updateChat call before it possibly throws, so a test can prove an
// attempt was or was not made.
function createFakeChatStore(events, options = {}) {
  const sessions = new Map();
  const messagesByChat = new Map();
  const updates = [];
  let counter = 0;
  const newId = (prefix) => `${prefix}-${++counter}`;

  return {
    updates,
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
      return { session: row, messages: (messagesByChat.get(chatId) ?? []).slice() };
    },
    async updateChat(chatUserId, chatId, patch) {
      updates.push({ chatId, patch });
      if (options.failTitleUpdate && patch.title !== undefined) throw new Error('chat title write failed');
      if (options.failFocusUpdate && patch.canvasNoteId !== undefined) throw new Error('canvas focus write failed');
      const row = sessions.get(chatId);
      if (!row || row.userId !== chatUserId) return undefined;
      if (patch.title !== undefined) row.title = patch.title;
      if (patch.canvasNoteId !== undefined) row.canvasNoteId = patch.canvasNoteId;
      row.updatedAt = new Date().toISOString();
      return row;
    },
    async appendMessages(chatUserId, chatId, messages) {
      const arr = messagesByChat.get(chatId) ?? [];
      for (const m of messages) {
        if (options.failAssistantAppend && m.role === 'assistant') throw new Error('assistant row write failed');
        arr.push({ messageId: newId('msg'), role: m.role, content: m.content, reasoning: m.reasoning });
        events?.push(`persist:${m.role}`);
      }
      messagesByChat.set(chatId, arr);
    },
  };
}

// Splits an SSE body into parsed frames plus whether [DONE] terminated it. Throws on anything that
// isn't a `data:` frame, so an accidental bare write can't slip through as a pass.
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

const echoTool = {
  definition: { name: 'echo', description: 'echoes its arguments', parameters: { type: 'object', properties: {} } },
  handler: async (args) => args,
};
const registry = createToolRegistry([echoTool]);

// Canvas's hook, used by the post-reply persistence cases: a tool whose result declares a focusHint
// makes the turn attempt a chat_sessions.canvas_note_id write after the reply is saved.
const focusTool = {
  definition: { name: 'touch_note', description: 'opens a note', parameters: { type: 'object', properties: {} } },
  handler: async () => ({ noteId: 'note-1' }),
  focusHint: (result) => result.noteId ?? null,
};
const focusRegistry = createToolRegistry([focusTool]);

async function startServer(llm, chats, pool, tools, settings = createFakeSettingsStore()) {
  const server = startHttpServer({
    routes: composeRoutes(),
    llm,
    db: createPostgresClient(pool),
    embeddings: createStubEmbeddingRuntime({ dimension: 8 }),
    tools,
    apiKeys,
    accessIdentity: { async userIdForAccessJwt() { return undefined; } },
    chats,
    adminApiKey: 'unused-here',
    credentials: createFakeCredentialStore(),
    settings,
    llmProfiles: {},
    modelName: 'dibbler',
    port: 0,
  });
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function chatStatus(base, chatId) {
  const res = await fetch(`${base}/v1/chat/status?chat_id=${encodeURIComponent(chatId)}`, { headers: auth });
  return res.json();
}

// --- Part 1: live streaming — role chunk, reasoning, discard on a tool round, final text, finish ---
{
  const events = [];
  let call = 0;
  const llm = {
    name: 'streaming-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, onDelta, _options, onReasoningDelta) {
      call++;
      events.push(`llm:${call}`);
      if (call === 1) {
        onDelta('Hel');
        onDelta('lo');
        onReasoningDelta?.('first thought');
        return {
          message: { role: 'assistant', content: 'Hello' },
          toolCalls: [{ id: 'call_1', name: 'echo', arguments: { text: 'hi' } }],
          reasoning: 'first thought',
        };
      }
      onDelta('final ');
      onDelta('answer');
      onReasoningDelta?.('second thought');
      return { message: { role: 'assistant', content: 'final answer' }, toolCalls: [], reasoning: 'second thought' };
    },
  };

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), createStubTools());

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'please echo' }], chat_id: chat.chatId, stream: true }),
  });
  const declaredType = res.headers.get('content-type') ?? '';
  const text = await res.text();
  const { frames, done } = parseSse(text);

  assert(res.status === 200 && declaredType.includes('text/event-stream'), 'a streaming turn answers 200 text/event-stream');
  assert(res.headers.get('x-accel-buffering') === 'no', 'the SSE response disables proxy buffering (x-accel-buffering: no)');

  const kinds = frames.map((f) => {
    if (f.dibbler_discard) return 'discard';
    if (f.choices?.[0]?.finish_reason === 'stop') return 'finish';
    const delta = f.choices?.[0]?.delta ?? {};
    if (delta.role === 'assistant') return 'role';
    if (typeof delta.reasoning_content === 'string') return `reasoning:${delta.reasoning_content}`;
    if (typeof delta.content === 'string') return `text:${delta.content}`;
    return 'unknown';
  });
  assert(
    JSON.stringify(kinds) ===
      JSON.stringify([
        'role',
        'text:Hel',
        'text:lo',
        'reasoning:first thought',
        'discard',
        'text:final ',
        'text:answer',
        'reasoning:second thought',
        'finish',
      ]),
    'the exact frame sequence is role, live text, live reasoning, discard at the tool round, final text, final reasoning, finish',
  );
  assert(done === 1 && text.trimEnd().endsWith('data: [DONE]'), 'the stream ends with exactly one [DONE] terminator');
  assert(
    frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 1 &&
      JSON.stringify(frames.at(-1).choices[0].delta) === '{}',
    'the finish frame is empty-delta with finish_reason stop',
  );

  const ids = new Set(frames.filter((f) => f.choices).map((f) => f.id));
  assert(ids.size === 1 && [...ids][0].startsWith('chatcmpl-'), 'every chunk of one response shares one chatcmpl id');
  assert(
    frames.every((f) => (f.choices ? f.object === 'chat.completion.chunk' : f.dibbler_discard === true)),
    'standard frames are chat.completion.chunk and the discard frame is its own shape, not a faked chunk',
  );
  assert(
    JSON.stringify(contentDeltas(frames)) === JSON.stringify(['Hel', 'lo', 'final ', 'answer']) &&
      !contentDeltas(frames).includes('final answer'),
    'the reply is delivered only as deltas — no duplicate full-reply chunk at the end',
  );
  assert(
    JSON.stringify(reasoningDeltas(frames)) === JSON.stringify(['first thought', 'second thought']),
    'reasoning arrives on its own delta.reasoning_content channel for every round',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  const assistant = detail.messages.filter((m) => m.role === 'assistant');
  assert(detail.messages.length === 2 && detail.messages[0].role === 'user', 'a streamed turn persists exactly one user row and one assistant row');
  assert(
    assistant.length === 1 && assistant[0].content === 'final answer' && assistant[0].reasoning === 'first thought\n\nsecond thought',
    'the persisted assistant row carries the final content and the joined reasoning',
  );
  assert(
    JSON.stringify(events.slice(0, 1)) === JSON.stringify(['persist:user']) &&
      events.indexOf('llm:1') > events.indexOf('persist:user') &&
      events.lastIndexOf('persist:assistant') > events.indexOf('llm:2'),
    'ordering: the user row is written first, the provider runs, the assistant row is written after',
  );
  assert((await chatStatus(base, chat.chatId)).active === false, 'a finished turn reports active:false on /v1/chat/status');
  assert((await chatStatus(base, chat.chatId)).status === null, 'the tool description is cleared once the turn finishes');

  server.close();
}

// --- Part 2: a provider with no completeStream still answers stream:true once ---
{
  const events = [];
  let call = 0;
  const llm = {
    name: 'blocking-stub',
    supportsVision: false,
    async complete() {
      call++;
      events.push(`llm:${call}`);
      if (call === 1) {
        return {
          message: { role: 'assistant', content: 'provisional tool-round text' },
          toolCalls: [{ id: 'call_1', name: 'echo', arguments: {} }],
          reasoning: 'tool thought',
        };
      }
      return { message: { role: 'assistant', content: 'fallback answer' }, toolCalls: [], reasoning: 'final thought' };
    },
  };

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), createStubTools());

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'echo' }], chat_id: chat.chatId, stream: true }),
  });
  const { frames, done } = parseSse(await res.text());

  assert(res.status === 200, 'a stream:true request against a non-streaming provider still answers 200');
  assert(
    JSON.stringify(contentDeltas(frames)) === JSON.stringify(['fallback answer']),
    'the fallback delivers its final reply exactly once, and never the tool round\'s text',
  );
  assert(frames.filter((f) => f.dibbler_discard).length === 0, 'the fallback never sends a discard frame — it never sent provisional text');
  assert(frames.at(-1).choices?.[0]?.finish_reason === 'stop' && done === 1, 'the fallback still closes with the finish chunk and [DONE]');
  assert(
    JSON.stringify(reasoningDeltas(frames)) === JSON.stringify(['final thought']),
    'the fallback delivers the final round\'s reasoning once',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 2 && detail.messages[1].content === 'fallback answer' && detail.messages[1].reasoning === 'tool thought\n\nfinal thought',
    'the fallback turn persists the final content and reasoning from every round',
  );

  server.close();
}

// --- Part 3: Stop — abort endpoint reaches a streamed turn; 499, no assistant row, status clears ---
{
  const events = [];
  let providerStarted = false;
  let providerAborts = 0;
  const llm = {
    name: 'abort-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, _onDelta, options) {
      providerStarted = true;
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

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), createStubTools());

  const pending = fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'stop me' }], chat_id: chat.chatId, stream: true }),
  });

  await waitFor(async () => providerStarted && (await chatStatus(base, chat.chatId)).active === true, 'the turn to be in flight');

  const abortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId }),
  });
  const abortBody = await abortRes.json();
  assert(abortRes.status === 200 && abortBody.aborted === true, 'POST /v1/chat/abort stops the in-flight turn and reports aborted:true');

  const stoppedRes = await pending;
  const stoppedBody = await stoppedRes.json();
  assert(stoppedRes.status === 499 && stoppedBody.error === 'stopped', 'the aborted request ends with 499 { error: "stopped" } when no delta had been sent');
  assert(providerAborts === 1, 'the provider itself saw the abort, so the work actually stopped rather than being abandoned');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 1 && detail.messages[0].role === 'user' && detail.messages[0].content === 'stop me',
    'a stopped turn leaves exactly the user row — no assistant row was written',
  );
  assert(detail.session.title === 'Named chat', 'a stopped turn does not generate a title');
  await waitFor(async () => (await chatStatus(base, chat.chatId)).active === false, 'the aborted turn to unregister');
  assert(true, 'status reports active:false once the aborted turn has unwound');

  // --- Part 4: abort route's own error cases ---
  const noAuthAbortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat.chatId }),
  });
  assert(noAuthAbortRes.status === 401, 'POST /v1/chat/abort with no auth returns 401');

  const unknownChatAbortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ chat_id: 'no-such-chat' }),
  });
  assert(unknownChatAbortRes.status === 404, 'POST /v1/chat/abort for an unknown chat returns 404');

  const otherUsersChatRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: { authorization: 'Bearer other-key', 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat.chatId }),
  });
  assert(otherUsersChatRes.status === 404, "POST /v1/chat/abort cannot reach another user's chat (same 404 as an unknown one)");

  const idleChat = await chats.createChat(userId, { title: 'Idle chat' });
  const idleAbortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ chat_id: idleChat.chatId }),
  });
  const idleAbortBody = await idleAbortRes.json();
  assert(
    idleAbortRes.status === 404 && idleAbortBody.error === 'no turn in flight for this chat',
    'POST /v1/chat/abort with nothing running returns 404 "no turn in flight for this chat"',
  );

  const badBodyAbortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({}),
  });
  assert(badBodyAbortRes.status === 400, 'POST /v1/chat/abort without a chat_id returns 400');

  const statusNoChatRes = await fetch(`${base}/v1/chat/status`, { headers: auth });
  const statusNoChatBody = await statusNoChatRes.json();
  assert(
    statusNoChatBody.status === null && statusNoChatBody.active === false,
    'GET /v1/chat/status with no chat_id keeps status:null and reports active:false',
  );

  server.close();
}

// --- Part 3b: Stop after text has started ends the SSE stream with an error frame, not a 499 ---
{
  const events = [];
  let providerStarted = false;
  let providerAborts = 0;
  const llm = {
    name: 'mid-stream-abort-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, onDelta, options) {
      providerStarted = true;
      onDelta('partial text');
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

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), registry);

  const pending = fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'stop mid-stream' }], chat_id: chat.chatId, stream: true }),
  });
  await waitFor(async () => providerStarted && (await chatStatus(base, chat.chatId)).active === true, 'the streamed turn to be in flight');

  const abortRes = await fetch(`${base}/v1/chat/abort`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ chat_id: chat.chatId }),
  });
  assert(abortRes.status === 200, 'POST /v1/chat/abort succeeds for a turn that has already sent deltas');

  const stoppedRes = await pending;
  const { frames, done } = parseSse(await stoppedRes.text());
  const errorFrame = frames.find((f) => f.dibbler_error === true);
  assert(stoppedRes.status === 200 && (stoppedRes.headers.get('content-type') ?? '').includes('text/event-stream'), 'a turn stopped mid-stream keeps its 200 SSE response (headers were already sent)');
  assert(providerAborts === 1, 'the provider saw the mid-stream abort');
  assert(
    errorFrame !== undefined && errorFrame.aborted === true && errorFrame.message === 'Stopped' && errorFrame.choices === undefined,
    'the stream ends with a dibbler_error frame flagged aborted:true and no choices wrapper',
  );
  assert(frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 0 && done === 1, 'an aborted stream sends [DONE] but no finish_reason:stop chunk');
  assert(
    JSON.stringify(contentDeltas(frames)) === JSON.stringify(['partial text']),
    'the text already streamed before the Stop stays on the wire — the error frame is what tells the client it was cut short',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 1 && detail.messages[0].role === 'user',
    'a mid-stream stop still writes no assistant row',
  );

  server.close();
}

// --- Part 3c: a provider failure after headers were sent becomes an error frame, not a 500 ---
{
  const events = [];
  const llm = {
    name: 'mid-stream-failure-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, onDelta) {
      onDelta('half a reply');
      throw new Error('provider exploded mid-stream');
    },
  };

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), registry);

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'break' }], chat_id: chat.chatId, stream: true }),
  });
  const { frames, done } = parseSse(await res.text());
  const errorFrame = frames.find((f) => f.dibbler_error === true);

  assert(res.status === 200, 'a failure after the first delta keeps the already-committed 200 SSE response');
  assert(
    errorFrame !== undefined && errorFrame.aborted === false && errorFrame.message === 'provider exploded mid-stream',
    'the error frame carries aborted:false and the provider message, distinguishing it from a Stop',
  );
  assert(done === 1, 'the failed stream is still terminated with [DONE] so the client stops reading');
  assert(
    JSON.stringify(contentDeltas(frames)) === JSON.stringify(['half a reply']),
    'the partial text before the failure is not retracted on the wire',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 1 && detail.messages[0].role === 'user' && detail.session.title === 'Named chat',
    'a failed streamed turn writes no assistant row and does not retitle the chat',
  );

  server.close();
}

// --- Part 5: a dropped client aborts its own turn; nothing is persisted but the user row ---
{
  const events = [];
  let providerStarted = false;
  let providerAborts = 0;
  const llm = {
    name: 'disconnect-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when the provider offers completeStream');
    },
    async completeStream(_messages, _tools, _onDelta, options) {
      providerStarted = true;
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

  const chats = createFakeChatStore(events);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  const { server, base } = await startServer(llm, chats, createFakePool(), createStubTools());

  const client = new AbortController();
  const pending = fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'drop me' }], chat_id: chat.chatId, stream: true }),
    signal: client.signal,
  }).catch((err) => err);

  await waitFor(async () => providerStarted && (await chatStatus(base, chat.chatId)).active === true, 'the turn to be in flight');
  client.abort();
  await pending;

  await waitFor(async () => (await chatStatus(base, chat.chatId)).active === false, 'the disconnected turn to unregister');
  assert(providerAborts === 1, 'a client disconnect aborts the turn through the same controller path as Stop');

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 1 && detail.messages[0].role === 'user' && detail.messages[0].content === 'drop me',
    'a disconnected turn persists the user row already written and no assistant row',
  );

  // The registry was unregistered on the disconnect path too, not just on a normal finish.
  assert((await chatStatus(base, chat.chatId)).active === false, 'no stale controller is left registered after a disconnect');

  server.close();
}

// --- Part 6: a failure persisting the assistant reply still terminates an already-started stream ---
{
  const events = [];
  let turnCall = 0;
  let titleCalls = 0;
  const llm = {
    name: 'assistant-write-fails-stub',
    supportsVision: false,
    async complete(_messages, definitions = []) {
      if (definitions.some((t) => t.name === 'set_title')) {
        titleCalls++;
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: 'title', name: 'set_title', arguments: { title: 'Generated title' } }],
        };
      }
      // The non-streaming companion request below (the JSON-status half of this case) drives this
      // path; the streamed turn itself never does.
      return { message: { role: 'assistant', content: 'non-stream reply' }, toolCalls: [] };
    },
    async completeStream(_messages, _tools, onDelta) {
      turnCall++;
      if (turnCall === 1) {
        onDelta('working on it');
        return { message: { role: 'assistant', content: 'working on it' }, toolCalls: [{ id: 'call_1', name: 'touch_note', arguments: {} }] };
      }
      onDelta('saved reply');
      return { message: { role: 'assistant', content: 'saved reply' }, toolCalls: [] };
    },
  };

  // New chat + a focus-hinting tool means the code that keeps running after the reply would, if it
  // got the chance, both title the chat and persist a canvas focus — so "neither was attempted" is a
  // meaningful assertion here rather than a vacuous one.
  const chats = createFakeChatStore(events, { failAssistantAppend: true });
  const chat = await chats.createChat(userId, {});
  const { server, base } = await startServer(llm, chats, createFakePool(), focusRegistry);

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'save this' }], chat_id: chat.chatId, stream: true }),
  });
  const { frames, done } = parseSse(await res.text());
  const errorFrame = frames.find((f) => f.dibbler_error === true);

  assert(res.status === 200, 'a post-reply persistence failure keeps the already-committed 200 SSE response');
  assert(
    errorFrame !== undefined && errorFrame.aborted === false && errorFrame.message === 'assistant row write failed',
    'the stream ends with a dibbler_error frame (aborted:false) carrying the persistence failure',
  );
  assert(done === 1, 'the failed stream is terminated with [DONE], not left as an open socket');
  assert(
    frames.filter((f) => f.choices?.[0]?.finish_reason === 'stop').length === 0,
    'no finish_reason:stop chunk is sent when the assistant row could not be saved',
  );
  assert(
    JSON.stringify(contentDeltas(frames)) === JSON.stringify(['working on it', 'saved reply']),
    'the text already streamed before the persistence failure stays on the wire',
  );
  assert(titleCalls === 0, 'no title generation was attempted after the assistant write failed');
  assert(
    chats.updates.length === 0,
    'no title or canvas update was attempted after the assistant write failed',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 1 && detail.messages[0].role === 'user' && detail.messages[0].content === 'save this',
    'the failed assistant write leaves exactly the user row',
  );
  assert(detail.session.title === 'New chat' && detail.session.canvasNoteId === null, 'the chat was neither titled nor focused');

  // Same failure before any header is committed: the non-streaming path answers with JSON, not a
  // silently empty 200.
  const nonStreamChat = await chats.createChat(userId, { title: 'Named chat' });
  const nonStreamRes = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'save this too' }], chat_id: nonStreamChat.chatId }),
  });
  const nonStreamBody = await nonStreamRes.json();
  assert(
    nonStreamRes.status === 500 && nonStreamBody.error === 'assistant row write failed',
    'the same assistant write failure on a non-streaming request returns 500 JSON with the reason',
  );

  server.close();
}

// --- Part 7: title/canvas failures are ancillary — the saved reply still finishes the stream ---
{
  const events = [];
  let turnCall = 0;
  let titleCalls = 0;
  const llm = {
    name: 'ancillary-failure-stub',
    supportsVision: false,
    async complete(_messages, definitions = []) {
      if (definitions.some((t) => t.name === 'set_title')) {
        titleCalls++;
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: 'title', name: 'set_title', arguments: { title: 'Generated title' } }],
        };
      }
      throw new Error('unexpected complete() call outside title generation');
    },
    async completeStream(_messages, _tools, onDelta) {
      turnCall++;
      if (turnCall === 1) {
        onDelta('checking the note');
        return { message: { role: 'assistant', content: 'checking the note' }, toolCalls: [{ id: 'call_1', name: 'touch_note', arguments: {} }] };
      }
      onDelta('here is the note');
      return { message: { role: 'assistant', content: 'here is the note' }, toolCalls: [] };
    },
  };

  const chats = createFakeChatStore(events, { failTitleUpdate: true, failFocusUpdate: true });
  const chat = await chats.createChat(userId, {});
  const { server, base } = await startServer(llm, chats, createFakePool(), focusRegistry);

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'open my note' }], chat_id: chat.chatId, stream: true }),
  });
  const { frames, done } = parseSse(await res.text());

  assert(res.status === 200 && done === 1, 'ancillary write failures do not stop the stream from completing');
  assert(frames.at(-1).choices?.[0]?.finish_reason === 'stop', 'the stream still ends with its normal finish chunk');
  assert(frames.every((f) => f.dibbler_error === undefined), 'no error frame is emitted for an ancillary write failure');
  assert(titleCalls === 1, 'title generation was attempted after the reply was saved');
  assert(
    chats.updates.length === 2 &&
      chats.updates[0].patch.title === 'Generated title' &&
      chats.updates[1].patch.canvasNoteId === 'note-1',
    'both ancillary writes were attempted, their failures swallowed (title first, then canvas focus)',
  );

  const detail = await chats.getChat(userId, chat.chatId);
  assert(
    detail.messages.length === 2 &&
      detail.messages[0].role === 'user' &&
      detail.messages[1].role === 'assistant' &&
      detail.messages[1].content === 'here is the note',
    'the assistant row was persisted before the ancillary failures, so the reply is not lost',
  );
  assert(detail.session.title === 'New chat' && detail.session.canvasNoteId === null, 'the failed ancillary writes changed nothing');

  server.close();
}

// --- Part 8: an unexpected error before headers goes through the 500 JSON path, not a hang ---
{
  const chats = createFakeChatStore([]);
  const chat = await chats.createChat(userId, { title: 'Named chat' });
  // The outer safety net's pre-header branch: the request gets as far as setup (user row persisted,
  // writer constructed but nothing written) and then fails reading a setting.
  const settings = {
    async get(key) {
      if (key === 'workspace_timezone') throw new Error('settings store unavailable');
      return undefined;
    },
    async set() {},
  };
  const llm = {
    name: 'never-reached-stub',
    supportsVision: false,
    async complete() {
      throw new Error('the model must not be called when setup failed');
    },
    async completeStream() {
      throw new Error('the model must not be called when setup failed');
    },
  };
  const { server, base } = await startServer(llm, chats, createFakePool(), registry, settings);

  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: jsonAuth,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'setup fails' }], chat_id: chat.chatId, stream: true }),
  });
  const body = await res.json();

  assert(
    res.status === 500 && body.error === 'settings store unavailable',
    'an unexpected setup error before any SSE header answers 500 JSON with the reason, not an open stream',
  );
  const detail = await chats.getChat(userId, chat.chatId);
  assert(detail.messages.length === 1 && detail.messages[0].role === 'user', 'the user row persisted before the failure is untouched');
  assert((await chatStatus(base, chat.chatId)).active === false, 'the finally cleanup still unregistered the controller on that path');

  server.close();
}

function createStubTools() {
  return registry;
}

if (process.exitCode) {
  console.error('\nchat streaming verification FAILED');
  process.exit(1);
}
console.log('\nchat streaming verification passed');
