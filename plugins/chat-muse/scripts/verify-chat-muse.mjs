// Proves the current-chat seam through the real loader contract: the tool only works with
// ctx.chatId, reads that chat under the scoped session, and makes one forced-schema LLM call.
//
// The fake sits at the Postgres and LLM boundaries; the tool's own validation and prompt building
// run unchanged. Run after `npm run build` (`npm run verify` does both).

import { info, registerTools } from '../dist/index.js';

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

async function rejects(fn, message) {
  try {
    await fn();
    console.error(`FAIL: ${message} (it resolved)`);
    process.exitCode = 1;
  } catch {
    console.log(`ok: ${message}`);
  }
}

function fakeSession(rows) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return rows;
    },
  };
}

const messages = [
  { message_id: 'm1', role: 'user', content: 'The kettle is on. Shall we sit outside?', created_at: '2026-11-13T00:00:01Z' },
  { message_id: 'm2', role: 'assistant', content: 'Yes — the light is lovely this time of day.', created_at: '2026-11-13T00:00:02Z' },
];

function fakeLlm() {
  return {
    name: 'fake',
    supportsVision: false,
    calls: 0,
    last: null,
    async complete(messages, tools, options) {
      this.calls += 1;
      this.last = { messages, tools, options };
      return {
        message: { role: 'assistant', content: '' },
        toolCalls: [
          {
            id: 'call-1',
            name: 'report_chat_mood',
            arguments: { mood: 'warm and unhurried', scene: 'A sunlit kitchen with the kettle just off the boil.' },
          },
        ],
      };
    },
  };
}

assert(info.id === 'chat-muse', 'info.id matches the package directory');
assert(info.checkbox === true, 'the package is opt-in');

const llm = fakeLlm();
const tools = await registerTools({ llm });
assert(tools.length === 1, 'registerTools returns the one tool');
const [tool] = tools;
assert(tool.definition.name === 'read_chat_mood', 'the tool is read_chat_mood');

// --- the happy path -------------------------------------------------------------------------
{
  const session = fakeSession(messages);
  const result = await tool.handler({ limit: 2 }, { userId: 'u1', db: session, chatId: 'chat-1' });

  assert(result.chatId === 'chat-1', 'the result names the turn chat');
  assert(result.messageCount === 2, 'the message count is reported');
  assert(result.mood === 'warm and unhurried', 'the mood is returned');
  assert(result.scene.startsWith('A sunlit kitchen'), 'the scene is returned');
  assert(session.calls[0].params[0] === 'chat-1', 'the chat is read under its own id');
  assert(llm.calls === 1, 'exactly one LLM call was made');

  const sent = llm.last.messages.map((message) => message.content).join('\n');
  assert(sent.includes('The kettle is on'), 'the transcript reaches the model');
  assert(llm.last.options.forceTool === 'report_chat_mood', 'the call is forced to the mood schema');
  assert(
    /do not quote or paraphrase names/i.test(llm.last.messages[0].content),
    'the prompt tells the model not to leak private detail',
  );
}

// --- no chat context ------------------------------------------------------------------------
{
  const before = llm.calls;
  await rejects(
    () => tool.handler({}, { userId: 'u1', db: fakeSession(messages) }),
    'the tool refuses a turn with no chat id',
  );
  assert(llm.calls === before, 'and it refuses before spending an LLM call');
}

// --- an empty chat --------------------------------------------------------------------------
{
  const before = llm.calls;
  const result = await tool.handler({}, { userId: 'u1', db: fakeSession([]), chatId: 'chat-empty' });
  assert(result.messageCount === 0, 'an empty chat is reported honestly');
  assert(result.mood === 'unwritten', 'an empty chat has a deterministic answer');
  assert(llm.calls === before, 'and it does not call the model for nothing');
}

// --- argument validation --------------------------------------------------------------------
await rejects(
  () => tool.handler({ limit: 0 }, { userId: 'u1', db: fakeSession(messages), chatId: 'chat-1' }),
  'a zero limit is rejected',
);
await rejects(
  () => tool.handler({ limit: 31 }, { userId: 'u1', db: fakeSession(messages), chatId: 'chat-1' }),
  'an excessive limit is rejected',
);
await rejects(
  () => tool.handler({ limit: 1.5 }, { userId: 'u1', db: fakeSession(messages), chatId: 'chat-1' }),
  'a fractional limit is rejected',
);

if (process.exitCode) {
  console.error('\nchat-muse verification FAILED');
  process.exit(1);
}
console.log('\nchat-muse verification passed');
