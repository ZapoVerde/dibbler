// Proves the agentic loop's control flow and DB-scoping wiring, per the Phase 2 build-order gate
// ("a stub/echo tool round-trips through the full loop with user_id scoping enforced").
//
// The fake pool below simulates exactly the two statements postgres.ts issues
// (set_config(...) then a query) with real per-connection state, so this proves the *plumbing*:
// runTurn threads userId -> withUserScope -> set_config -> the tool's query -> back through the
// loop to the LLM's final reply, without ever crossing between two concurrent scopes. It does
// NOT prove Postgres's RLS policies themselves reject cross-user access — that's already proven
// against the real deployed database by db/checks/verify_rls.sql (Phase 1). Proving this same
// wiring against the real, RLS-enforcing Postgres is the natural first thing to do once the
// orchestrator is deployed as a real service (Phase 4).

import { createStubLlmProvider } from '../dist/io/llm/stub.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { runTurn } from '../dist/orchestrator/loop.js';
import { whoamiTool } from '../dist/tools/whoamiTool.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const setConfigCalls = [];
  return {
    setConfigCalls,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            setConfigCalls.push(scopedUserId);
            return { rows: [] };
          }
          if (sql.includes('app_current_user_id()')) {
            return { rows: [{ app_current_user_id: scopedUserId }] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

async function runForUser(userId) {
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = createToolRegistry([whoamiTool]);

  const llm = createStubLlmProvider([
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'call_1', name: 'whoami', arguments: {} }],
    },
    {
      message: { role: 'assistant', content: `done for ${userId}` },
      toolCalls: [],
    },
  ]);

  const result = await runTurn({
    userId,
    taskId: `task-${userId}`,
    messages: [{ role: 'user', content: 'who am I?' }],
    llm,
    db,
    tools,
  });
  return { reply: result.content, setConfigCalls: pool.setConfigCalls };
}

const alice = await runForUser('11111111-1111-1111-1111-111111111111');
assert(alice.reply === 'done for 11111111-1111-1111-1111-111111111111', 'loop returns the LLM\'s final reply after the tool round-trip');
assert(
  alice.setConfigCalls.length === 1 && alice.setConfigCalls[0] === '11111111-1111-1111-1111-111111111111',
  'the tool call was scoped to the requesting user exactly once',
);

const bob = await runForUser('22222222-2222-2222-2222-222222222222');
assert(
  bob.setConfigCalls[0] === '22222222-2222-2222-2222-222222222222',
  'a second, concurrent-in-spirit request scopes independently to its own user',
);
assert(
  alice.setConfigCalls[0] !== bob.setConfigCalls[0],
  'no cross-request leakage between two different users\' scoping',
);

// A tool call for a name the registry doesn't have must degrade gracefully (an error payload
// fed back to the LLM), never throw out of the loop and never silently no-op.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = createToolRegistry([]); // no tools registered
  const llm = createStubLlmProvider([
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'call_1', name: 'nonexistent', arguments: {} }],
    },
    { message: { role: 'assistant', content: 'handled the missing tool' }, toolCalls: [] },
  ]);
  const result = await runTurn({
    userId: 'x',
    taskId: 'task-missing-tool',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
  });
  assert(result.content === 'handled the missing tool', 'an unknown tool name degrades gracefully instead of crashing the loop');
  assert(result.focusedNoteId === undefined, 'no focusHint anywhere means focusedNoteId stays undefined');
}

// Canvas: a tool declaring focusHint surfaces its result through runTurn, last-call-wins, and a
// focusHint that throws doesn't take the reply down with it.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const focusingTool = {
    definition: { name: 'touch_note', description: 'test', parameters: { type: 'object', properties: {} } },
    handler: async () => ({ noteId: 'note-a' }),
    focusHint: (result) => result.noteId ?? null,
  };
  const tools = createToolRegistry([focusingTool]);
  const llm = createStubLlmProvider([
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'call_1', name: 'touch_note', arguments: {} }],
    },
    { message: { role: 'assistant', content: 'done' }, toolCalls: [] },
  ]);
  const result = await runTurn({ userId: 'x', taskId: 'task-focus-hint', messages: [{ role: 'user', content: 'hi' }], llm, db, tools });
  assert(result.focusedNoteId === 'note-a', 'a tool call\'s focusHint surfaces as runTurn\'s focusedNoteId');
}
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const throwingTool = {
    definition: { name: 'touch_note', description: 'test', parameters: { type: 'object', properties: {} } },
    handler: async () => ({ noteId: 'note-a' }),
    focusHint: () => {
      throw new Error('focusHint blew up');
    },
  };
  const tools = createToolRegistry([throwingTool]);
  const llm = createStubLlmProvider([
    {
      message: { role: 'assistant', content: '' },
      toolCalls: [{ id: 'call_1', name: 'touch_note', arguments: {} }],
    },
    { message: { role: 'assistant', content: 'done anyway' }, toolCalls: [] },
  ]);
  const result = await runTurn({ userId: 'x', taskId: 'task-focus-hint', messages: [{ role: 'user', content: 'hi' }], llm, db, tools });
  assert(result.content === 'done anyway', 'a throwing focusHint never breaks the turn\'s reply');
  assert(result.focusedNoteId === undefined, 'a throwing focusHint just leaves focusedNoteId unset');
}

// maxToolRounds is a *tool-round* budget, not an LLM-call budget: a turn that uses every round
// still gets one final tools-free completion that sees that last round's results. The old loop
// spent its final pass executing tools and then threw the results away without asking for a reply,
// so any turn that used its whole budget failed (the live 2026-08-01 list-turn incident).
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = createToolRegistry([whoamiTool]);
  const seenCalls = [];
  const toolRounds = 3;
  let call = 0;
  const llm = {
    name: 'stub',
    supportsVision: false,
    async complete(messages, definitions) {
      call++;
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      seenCalls.push({
        toolsOffered: definitions.length,
        lastMessage: messages[messages.length - 1],
        system,
        systemCount: messages.filter((m) => m.role === 'system').length,
      });
      if (call <= toolRounds) {
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: `call_${call}`, name: 'whoami', arguments: {} }],
        };
      }
      return { message: { role: 'assistant', content: 'answered from the last tool result' }, toolCalls: [] };
    },
  };
  const result = await runTurn({
    userId: 'x',
    taskId: 'task-tool-budget',
    messages: [{ role: 'user', content: 'hi' }],
    systemPrompt: 'You are a test assistant.',
    llm,
    db,
    tools,
    maxToolRounds: toolRounds,
  });
  assert(result.content === 'answered from the last tool result', 'a turn that spends its whole tool budget still returns a final reply');
  assert(call === toolRounds + 1, 'the final reply costs exactly one extra completion, not a discarded tool round');
  assert(seenCalls.at(-1).toolsOffered === 0, 'the extra completion is made with tools disabled');
  assert(seenCalls.at(-1).lastMessage.role === 'tool', 'the final reply call still sees the last tool round\'s results');
  assert(seenCalls[0].system.includes('You are a test assistant.'), 'the caller\'s own system prompt is preserved, not replaced');
  assert(seenCalls[0].system.includes('up to 3 rounds of tool calls'), 'the budget is stated to the model before the first round');
  assert(seenCalls.at(-1).system.includes('now spent') && seenCalls.at(-1).system.includes('no tools are available'), 'the closing call is told the budget is spent');
  assert(seenCalls.at(-1).system.includes('no pressure') && seenCalls.at(-1).system.includes('next message'), 'the closing call says unfinished work can continue next round');
  assert(seenCalls.at(-1).systemCount === 1, 'the closing instruction amends the one system message rather than adding a second (Anthropic drops extras)');
}

// A tools-free turn has nothing to budget, so it isn't given a budget note at all.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  let systemCount = -1;
  const llm = {
    name: 'stub',
    supportsVision: false,
    async complete(messages) {
      systemCount = messages.filter((m) => m.role === 'system').length;
      return { message: { role: 'assistant', content: 'plain reply' }, toolCalls: [] };
    },
  };
  const result = await runTurn({
    userId: 'x',
    taskId: 'task-no-tool-manifest',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools: createToolRegistry([]),
  });
  assert(result.content === 'plain reply', 'a turn with no registered tools still replies normally');
  assert(systemCount === 0, 'a turn with no registered tools gets no tool-budget note');
}

// A tool result carrying a download_id is recorded on the turn's status side channel, which is how
// the chat page learns a file landed on the server without ever seeing the tool result itself.
{
  const { getTurnDownloads } = await import('../dist/orchestrator/turnStatus.js');
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const saveTool = {
    definition: { name: 'save_a_file', description: 'x', parameters: { type: 'object', properties: {} } },
    handler: async () => ({ download_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', saved: true }),
  };
  const tools = createToolRegistry([saveTool]);
  let round = 0;
  const llm = {
    name: 'stub',
    supportsVision: false,
    async complete() {
      round += 1;
      return round === 1
        ? { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'call_1', name: 'save_a_file', arguments: {} }] }
        : { message: { role: 'assistant', content: 'saved it' }, toolCalls: [] };
    },
  };
  await runTurn({
    userId: 'x',
    taskId: 'task-download-side-channel',
    messages: [{ role: 'user', content: 'grab that file' }],
    llm,
    db,
    tools,
  });
  assert(
    getTurnDownloads('task-download-side-channel').join(',') === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    'a tool result with a download_id is surfaced on the status side channel after the turn ends',
  );
}

// maxToolRounds: 0 is a valid "don't use tools, just answer" turn.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = createToolRegistry([whoamiTool]);
  let toolsOffered = -1;
  const llm = {
    name: 'stub',
    supportsVision: false,
    async complete(_messages, definitions) {
      toolsOffered = definitions.length;
      return { message: { role: 'assistant', content: 'answered without tools' }, toolCalls: [] };
    },
  };
  const result = await runTurn({
    userId: 'x',
    taskId: 'task-no-tools',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
    maxToolRounds: 0,
  });
  assert(result.content === 'answered without tools', 'maxToolRounds: 0 still returns the model\'s reply');
  assert(toolsOffered === 0, 'maxToolRounds: 0 makes the one call with tools disabled');
}

// A provider that returns a tool call even though none were offered fails visibly, naming the
// tool, instead of looping or silently dropping it.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = createToolRegistry([whoamiTool]);
  const llm = {
    name: 'stub',
    supportsVision: false,
    async complete() {
      return {
        message: { role: 'assistant', content: '' },
        toolCalls: [{ id: 'call_x', name: 'whoami', arguments: {} }],
      };
    },
  };
  let thrown;
  try {
    await runTurn({
      userId: 'x',
      taskId: 'task-ignores-empty-tools',
      messages: [{ role: 'user', content: 'hi' }],
      llm,
      db,
      tools,
      maxToolRounds: 1,
    });
  } catch (err) {
    thrown = err;
  }
  assert(thrown instanceof Error && thrown.message.includes('whoami') && thrown.message.includes('maxToolRounds'), 'a tool call on the tools-free final reply fails with a diagnosable error');
}

if (process.exitCode) {
  console.error('\nloop verification FAILED');
  process.exit(1);
}
console.log('\nloop verification passed');
