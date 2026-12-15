// Proves the current-chat read seam: the helper's scoping/limit/order, the tool's chat binding, and
// the fact that runTurn actually passes the chat id into a handler.
//
// Why this is not just an integration test: the two failure modes are silent. A tool that accepts a
// chat id as an argument can read sideways; a tool whose context never receives the id fails only
// when someone tries to use it. Both are visible here, before a chat is involved.

import { readFileSync } from 'node:fs';
import {
  clampRecentLimit,
  readRecentChatMessages,
  RECENT_MESSAGES_DEFAULT,
  RECENT_MESSAGES_MAX,
} from '../dist/io/chatSessions/recentMessages.js';
import { createGetRecentMessagesTool } from '../dist/tools/getRecentMessagesTool.js';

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

// --- 1. limit clamping ----------------------------------------------------------------------
assert(clampRecentLimit(undefined) === RECENT_MESSAGES_DEFAULT, 'an absent limit uses the default');
assert(clampRecentLimit(0) === 1, 'a zero limit is raised to one');
assert(clampRecentLimit(-4) === 1, 'a negative limit is raised to one');
assert(clampRecentLimit(999) === RECENT_MESSAGES_MAX, 'an excessive limit is capped');
assert(clampRecentLimit(3.9) === 3, 'a fractional limit is truncated');
assert(clampRecentLimit(Number.NaN) === RECENT_MESSAGES_DEFAULT, 'a non-finite limit uses the default');

// --- 2. the helper: newest-N subquery, oldest-first result, scoped by chat ------------------
{
  const session = fakeSession([
    { message_id: 'm1', role: 'user', content: 'first', created_at: '2026-11-13T00:00:01Z' },
    { message_id: 'm2', role: 'assistant', content: 'second', created_at: '2026-11-13T00:00:02Z' },
  ]);
  const messages = await readRecentChatMessages(session, 'chat-1', 7);
  assert(messages.length === 2, 'the helper returns every row the query produced');
  assert(messages[0].messageId === 'm1' && messages[1].messageId === 'm2', 'rows are handed back oldest-first');
  const [{ sql, params }] = session.calls;
  assert(/from chat_messages/.test(sql), 'the helper reads chat_messages');
  assert(/where chat_id = \$1/.test(sql), 'the helper scopes to the supplied chat');
  assert(/order by created_at desc, message_id desc/.test(sql), 'the inner query takes the newest rows');
  assert(/order by created_at, message_id/.test(sql), 'the outer query restores chronological order');
  assert(params[0] === 'chat-1' && params[1] === 7, 'the chat id and limit are parameterized');
}

// --- 3. the tool never accepts a chat id; it uses the turn's ---------------------------------
{
  const tool = createGetRecentMessagesTool();
  const rows = [
    { message_id: 'm1', role: 'user', content: 'hello', created_at: '2026-11-13T00:00:01Z' },
  ];

  await rejects(
    () => tool.handler({}, { userId: 'u1', db: fakeSession(rows) }),
    'the tool refuses a call with no chat context',
  );

  const session = fakeSession(rows);
  const result = await tool.handler({ limit: 3 }, { userId: 'u1', db: session, chatId: 'chat-1' });
  assert(result.chatId === 'chat-1', 'the result names the turn chat');
  assert(result.count === 1 && result.messages[0].messageId === 'm1', 'the tool returns the helper rows');
  assert(session.calls[0].params[0] === 'chat-1' && session.calls[0].params[1] === 3, 'the tool passes the chat and limit through');

  const defaulted = fakeSession(rows);
  await tool.handler({}, { userId: 'u1', db: defaulted, chatId: 'chat-1' });
  assert(defaulted.calls[0].params[1] === RECENT_MESSAGES_DEFAULT, 'an absent argument uses the default limit');

  await rejects(
    () => tool.handler({ limit: 0 }, { userId: 'u1', db: fakeSession(rows), chatId: 'chat-1' }),
    'a zero limit is rejected at the tool boundary',
  );
  await rejects(
    () => tool.handler({ limit: RECENT_MESSAGES_MAX + 1 }, { userId: 'u1', db: fakeSession(rows), chatId: 'chat-1' }),
    'an excessive limit is rejected at the tool boundary',
  );
  await rejects(
    () => tool.handler({ limit: 1.5 }, { userId: 'u1', db: fakeSession(rows), chatId: 'chat-1' }),
    'a fractional limit is rejected at the tool boundary',
  );
}

// --- 4. an oversized message is capped and flagged ------------------------------------------
{
  const long = 'x'.repeat(5_000);
  const tool = createGetRecentMessagesTool();
  const result = await tool.handler({}, {
    userId: 'u1',
    db: fakeSession([{ message_id: 'm1', role: 'assistant', content: long, created_at: '2026-11-13T00:00:01Z' }]),
    chatId: 'chat-1',
  });
  assert(result.messages[0].content.length === 4_000, 'a long message is capped before it reaches the model');
  assert(result.messages[0].truncated === true, 'truncation is reported, not hidden');
}

// --- 5. the seam is wired, not just available ----------------------------------------------
{
  const runTurn = readFileSync(new URL('../src/orchestrator/loop/runTurn.ts', import.meta.url), 'utf8');
  assert(
    /tool\.handler\(call\.arguments, \{ userId, db: session, chatId: opts\.chatId \}\)/.test(runTurn),
    'runTurn passes opts.chatId into the tool handler',
  );

  const invocation = readFileSync(new URL('../src/server/toolInvocation.ts', import.meta.url), 'utf8');
  assert(
    /tool\.handler\(args, \{ userId, db: session \}\)/.test(invocation),
    'an external OpenAPI invocation has no chat id to pass, so the tool errs instead of guessing',
  );

  const core = readFileSync(new URL('../src/tools/coreTools.ts', import.meta.url), 'utf8');
  assert(/createGetRecentMessagesTool\(\)/.test(core), 'the core tool is registered');

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert(
    pkg.exports['./chat-messages'] === './dist/io/chatSessions/recentMessages.js',
    'the helper is exported for a package to import',
  );
}

if (process.exitCode) {
  console.error('\nrecent-messages verification FAILED');
  process.exit(1);
}
console.log('\nrecent-messages verification passed');
