// Proves the turn loop's streaming path end to end: live text/reasoning deltas, onDiscard exactly
// where a streamed tool round ends, reasoning accumulated across rounds, the non-streaming
// fallback delivering a final reply once, and cancellation through turnAbort.ts. The fake pool is
// the same one verify-loop.mjs uses, so the tool still runs through a real user-scoped transaction.
//
// loop.ts is driven for real; only the LlmProvider is a stub. No network is touched.

import { createPostgresClient } from '../dist/io/postgres.js';
import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { runTurn } from '../dist/orchestrator/loop.js';
import { createTurnLiveProjection } from '../dist/orchestrator/turnLiveProjection.js';
import { abortTurn, isAbortError, isTurnActive, registerTurnAbort, unregisterTurnAbort } from '../dist/orchestrator/turnAbort.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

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

function makeTool(events) {
  return {
    definition: { name: 'echo', description: 'echoes text', parameters: { type: 'object', properties: {} } },
    handler: async (args) => {
      events.push('tool');
      return { echoed: args.text };
    },
  };
}

// --- turnAbort.ts on its own ---
{
  const first = registerTurnAbort('task-a');
  const second = registerTurnAbort('task-a');
  assert(isTurnActive('task-a') === true, 'isTurnActive is true while a controller is registered');
  assert(isTurnActive('never-registered') === false, 'isTurnActive on an unknown taskId is false, not an error');
  assert(abortTurn('task-a') === true, 'abortTurn reports that it aborted a registered turn');
  assert(first.signal.aborted && second.signal.aborted, 'abortTurn aborts every controller registered under one taskId');
  assert(isTurnActive('task-a') === true, 'isTurnActive stays true after abort until the turn unregisters — aborting is not finishing');

  unregisterTurnAbort('task-a', first);
  assert(abortTurn('task-a') === true, 'unregistering one controller leaves the other registered');
  unregisterTurnAbort('task-a', second);
  assert(abortTurn('task-a') === false, 'unregistering the last controller removes the key; abortTurn then reports none');
  assert(isTurnActive('task-a') === false, 'isTurnActive is false once the last controller unregisters');
  assert(abortTurn('never-registered') === false, 'abortTurn on an unknown taskId is false, not an error');

  assert(isAbortError(new DOMException('The operation was aborted.', 'AbortError')), 'isAbortError accepts a DOMException (not an Error subclass)');
  assert(isAbortError({ name: 'AbortError' }), 'isAbortError accepts a plain abort-shaped object');
  assert(!isAbortError(new Error('nope')), 'isAbortError rejects an ordinary Error');
  assert(!isAbortError(undefined) && !isAbortError(null), 'isAbortError rejects null/undefined');
}

// --- streaming provider: live deltas, one discard after the tool round, reasoning from both rounds ---
{
  const events = [];
  const deltas = [];
  const reasoningDeltas = [];
  let discards = 0;
  let calls = 0;
  let sawToolResult = false;

  const llm = {
    name: 'stream-stub',
    supportsVision: false,
    async complete() {
      throw new Error('complete() should not be called when completeStream is available');
    },
    async completeStream(messages, _tools, onDelta, _options, onReasoningDelta) {
      calls++;
      if (calls === 1) {
        onDelta('Hel');
        onDelta('lo');
        onReasoningDelta?.('first thought');
        return {
          message: { role: 'assistant', content: 'Hello' },
          toolCalls: [{ id: 'call_1', name: 'echo', arguments: { text: 'hi' } }],
          reasoning: 'first thought',
        };
      }
      sawToolResult = messages.some((m) => m.role === 'tool' && m.toolCallId === 'call_1');
      onDelta('final ');
      onDelta('answer');
      onReasoningDelta?.('second thought');
      return { message: { role: 'assistant', content: 'final answer' }, toolCalls: [], reasoning: 'second thought' };
    },
  };

  const db = createPostgresClient(createFakePool());
  const tools = createToolRegistry([makeTool(events)]);
  const result = await runTurn({
    userId: 'u1',
    taskId: 'task-streaming',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
    stream: {
      onDelta: (text) => {
        deltas.push(text);
        events.push(`delta:${text}`);
      },
      onReasoningDelta: (text) => reasoningDeltas.push(text),
      onDiscard: () => {
        discards++;
        events.push('discard');
      },
    },
  });

  assert(deepEqual(deltas, ['Hel', 'lo', 'final ', 'answer']), 'every streamed text delta reaches onDelta, in order, live');
  assert(discards === 1, 'onDiscard fires exactly once, for the one round that ended in tool calls');
  assert(events.indexOf('discard') > events.lastIndexOf('delta:lo') && events.indexOf('discard') < events.indexOf('tool'), 'onDiscard runs after the round\'s text and before the tool executes');
  assert(events.filter((e) => e === 'tool').length === 1, 'the tool call executes once');
  assert(result.content === 'final answer', 'the turn returns the final round\'s content, not the discarded round\'s');
  assert(deepEqual(reasoningDeltas, ['first thought', 'second thought']), 'reasoning deltas arrive on their own channel for both rounds');
  assert(result.reasoning === 'first thought\n\nsecond thought', 'reasoning is accumulated across every round, blank-line separated');
  assert(sawToolResult, 'the second round sees the tool result from the first round');
}

// --- steps: the loop reports each tool call as one start/end pair, with the handler's outcome ---
{
  const stepEvents = [];
  let calls = 0;

  const llm = {
    name: 'step-stub',
    supportsVision: false,
    async complete() {
      calls++;
      if (calls === 1) {
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: 'call_step', name: 'echo', arguments: { text: 'hi' } }],
        };
      }
      return { message: { role: 'assistant', content: 'done' }, toolCalls: [] };
    },
  };

  await runTurn({
    userId: 'u1',
    taskId: 'task-steps',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([makeTool([])]),
    stream: {
      onDelta: () => {},
      onStepStart: (step) => stepEvents.push({ kind: 'start', ...step }),
      onStepEnd: (step) => stepEvents.push({ kind: 'end', ...step }),
    },
  });

  assert(stepEvents.length === 2, 'one tool call reports exactly one step start and one step end');
  const [start, end] = stepEvents;
  assert(
    start.kind === 'start' && start.id === 'call_step' && start.status === 'running',
    'a step starts running under the provider tool-call id',
  );
  assert(
    typeof start.label === 'string' && start.label.length > 0,
    'each step carries a human label from describeToolCall',
  );
  assert(
    end.kind === 'end' && end.id === 'call_step' && end.status === 'ok',
    'the matching end reports ok for the same id',
  );
  assert(
    typeof end.durationMs === 'number' && end.durationMs >= 0,
    'the end carries a non-negative duration',
  );
}

// --- projection: a start and its end are one entry, and a reconnecting observer sees the trace ---
{
  const projection = createTurnLiveProjection();
  projection.begin('u1', 'c1', 't1');
  const frames = [];
  const sub = projection.subscribe('u1', 'c1', 't1', undefined, (frame) => frames.push(frame));
  assert(sub.found, 'a fresh projection reports found');

  projection.stepStart('u1', 'c1', 't1', { id: 'step_1', label: 'Checking a list', status: 'running' });
  projection.stepEnd('u1', 'c1', 't1', {
    id: 'step_1',
    label: 'Checking a list',
    status: 'ok',
    durationMs: 12,
  });

  const snapshot = projection.snapshot('u1', 'c1', 't1');
  assert(snapshot?.steps?.length === 1, 'a start and its end update one entry rather than appending two');
  assert(
    snapshot.steps[0].status === 'ok' && snapshot.steps[0].durationMs === 12,
    'the end carries the final status and duration on that entry',
  );
  assert(
    frames.some((frame) => frame.type === 'step' && frame.steps?.[0]?.status === 'running'),
    'an observer sees the step start before it finishes',
  );
  sub.close();
}

// --- no completeStream: stream requested, final reply delivered once, nothing discarded ---
{
  const events = [];
  const deltas = [];
  const reasoningDeltas = [];
  let discards = 0;
  let calls = 0;

  const llm = {
    name: 'blocking-stub',
    supportsVision: false,
    async complete() {
      calls++;
      if (calls === 1) {
        return {
          message: { role: 'assistant', content: 'provisional text never delivered' },
          toolCalls: [{ id: 'call_1', name: 'echo', arguments: { text: 'hi' } }],
          reasoning: 'tool thought',
        };
      }
      return { message: { role: 'assistant', content: 'fallback answer' }, toolCalls: [], reasoning: 'final thought' };
    },
  };

  const db = createPostgresClient(createFakePool());
  const tools = createToolRegistry([makeTool(events)]);
  const result = await runTurn({
    userId: 'u1',
    taskId: 'task-fallback',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
    stream: {
      onDelta: (text) => deltas.push(text),
      onReasoningDelta: (text) => reasoningDeltas.push(text),
      onDiscard: () => discards++,
    },
  });

  assert(deepEqual(deltas, ['fallback answer']), 'a non-streaming fallback delivers the final reply once (not its tool-round text)');
  assert(deltas[0] === result.content, 'the one delivered chunk is exactly the returned content — no duplicate');
  assert(deepEqual(reasoningDeltas, ['final thought']), 'the fallback delivers the final round\'s reasoning once');
  assert(discards === 0, 'a non-streaming fallback never discards: it never sent provisional text');
  assert(events.filter((e) => e === 'tool').length === 1, 'the tool still executes on the fallback path');
  assert(result.reasoning === 'tool thought\n\nfinal thought', 'fallback reasoning is still accumulated from tool rounds too');
}

// --- abort: abortTurn reaches a runTurn that registered its own controller ---
{
  const taskId = 'task-abort';
  let toolRuns = 0;
  let aborted = 0;

  const llm = {
    name: 'abort-stub',
    supportsVision: false,
    async completeStream(_messages, _tools, _onDelta, options) {
      return new Promise((_resolve, reject) => {
        const signal = options?.signal;
        const onAbort = () => {
          aborted++;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };

  const tool = {
    definition: { name: 'echo', description: 'echoes text', parameters: { type: 'object', properties: {} } },
    handler: async () => {
      toolRuns++;
      return { ok: true };
    },
  };

  const db = createPostgresClient(createFakePool());
  const tools = createToolRegistry([tool]);
  const pending = runTurn({
    userId: 'u1',
    taskId,
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
    stream: { onDelta: () => {} },
  });

  assert(abortTurn(taskId) === true, 'abortTurn finds the controller runTurn registered for its own taskId');
  let thrown;
  try {
    await pending;
  } catch (err) {
    thrown = err;
  }
  assert(thrown?.name === 'AbortError', 'an aborted turn rejects with AbortError, not a provider-specific error');
  assert(isAbortError(thrown), 'isAbortError recognizes the turn\'s abort');
  assert(aborted === 1, 'the provider observed exactly one abort');
  assert(toolRuns === 0, 'no tool handler ran after the abort');
  assert(abortTurn(taskId) === false, 'runTurn unregistered its controller in finally, so the key is gone');
}

// --- a caller-supplied signal is used but never registered; the caller owns aborting it ---
{
  const taskId = 'task-caller-signal';
  const controller = new AbortController();
  const llm = {
    name: 'abort-stub',
    supportsVision: false,
    async completeStream(_messages, _tools, _onDelta, options) {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true },
        );
      });
    },
  };

  const pending = runTurn({
    userId: 'u1',
    taskId,
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db: createPostgresClient(createFakePool()),
    tools: createToolRegistry([]),
    signal: controller.signal,
    stream: { onDelta: () => {} },
  });

  assert(abortTurn(taskId) === false, 'a caller-supplied signal is not registered under taskId');
  controller.abort();
  let thrown;
  try {
    await pending;
  } catch (err) {
    thrown = err;
  }
  assert(thrown?.name === 'AbortError', 'the caller\'s own signal still cancels the turn');
}

// --- maxToolRounds still closes with a final tools-disabled reply on the streaming path ---
{
  const toolRounds = 2;
  const offered = [];
  let calls = 0;
  let discards = 0;

  const llm = {
    name: 'stream-stub',
    supportsVision: false,
    async completeStream(_messages, definitions, onDelta) {
      calls++;
      offered.push(definitions.length);
      if (calls <= toolRounds) {
        onDelta(`round ${calls} thinking`);
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: `call_${calls}`, name: 'echo', arguments: { text: String(calls) } }],
        };
      }
      onDelta('closing reply');
      return { message: { role: 'assistant', content: 'closing reply' }, toolCalls: [] };
    },
  };

  const db = createPostgresClient(createFakePool());
  const tools = createToolRegistry([makeTool([])]);
  const result = await runTurn({
    userId: 'u1',
    taskId: 'task-stream-budget',
    messages: [{ role: 'user', content: 'hi' }],
    llm,
    db,
    tools,
    maxToolRounds: toolRounds,
    stream: { onDelta: () => {}, onDiscard: () => discards++ },
  });

  assert(result.content === 'closing reply', 'the streaming path still closes with a reply after the tool budget is spent');
  assert(calls === toolRounds + 1, 'the closing reply costs exactly one extra completion');
  assert(offered.at(-1) === 0, 'the closing completion is made with tools disabled');
  assert(discards === toolRounds, 'each streamed tool round discards once; the final reply does not');
}

if (process.exitCode) {
  console.error('\nstreaming turn verification FAILED');
  process.exit(1);
}
console.log('\nstreaming turn verification passed');
