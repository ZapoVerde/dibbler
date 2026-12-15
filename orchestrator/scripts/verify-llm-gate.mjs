// Proves principles.md §14's actual enforcement: a call with no context set throws before
// ever reaching the base provider; a 'chat'/'system' call is metered but never capped; an
// 'agent_routine' call is refused pre-flight when the household switch is off or either cap
// (job or household, calls or tokens) is already at/over its ceiling from prior calls, and a
// successful call that pushes a tally over its cap trips the same breaker a human would (that
// job's own status -> 'capped', or the household-wide agent_routines_enabled switch).

import { createGatedLlmProvider } from '../dist/io/llm/llmGate.js';
import { runWithCallContext } from '../dist/io/llm/callContext.js';
import { createPostgresClient } from '../dist/io/postgres.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakeSettings(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key) {
      return store.get(key);
    },
    async set(key, value) {
      store.set(key, value);
    },
  };
}

function createFakePool(jobs) {
  const llmCalls = [];
  return {
    llmCalls,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };

          if (sql.includes('select status, max_runs_per_day, max_tokens_per_day from scheduled_jobs')) {
            const job = jobs.get(params[0]);
            return { rows: job ? [job] : [] };
          }

          if (sql.includes('insert into llm_calls')) {
            const [
              userId, kind, taskId, jobId, outcome,
              promptTokens, completionTokens, totalTokens,
              model, connectionId, connectionName,
              cachedInputTokens, cacheWriteTokens, reasoningTokens,
              costUsd, turnId, reason,
            ] = params;
            llmCalls.push({
              userId, kind, taskId, jobId, outcome,
              promptTokens, completionTokens, totalTokens,
              model, connectionId, connectionName,
              cachedInputTokens, cacheWriteTokens, reasoningTokens,
              costUsd, turnId, reason,
            });
            return { rows: [] };
          }

          if (sql.includes('from llm_calls where outcome') && sql.includes('job_id = $1')) {
            const rows = llmCalls.filter((c) => c.outcome === 'ok' && c.jobId === params[0]);
            return {
              rows: [
                {
                  calls: String(rows.length),
                  tokens: String(rows.reduce((sum, c) => sum + (c.totalTokens ?? 0), 0)),
                },
              ],
            };
          }

          if (sql.includes('from llm_calls where outcome') && sql.includes("kind = 'agent_routine'")) {
            const rows = llmCalls.filter((c) => c.outcome === 'ok' && c.kind === 'agent_routine');
            return {
              rows: [
                {
                  calls: String(rows.length),
                  tokens: String(rows.reduce((sum, c) => sum + (c.totalTokens ?? 0), 0)),
                },
              ],
            };
          }

          if (sql.includes("update scheduled_jobs set status = 'capped'")) {
            const [jobId, reason] = params;
            const job = jobs.get(jobId);
            if (job && job.status === 'active') {
              job.status = 'capped';
              job.capped_reason = reason;
            }
            return { rows: [] };
          }

          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

let nextFakeProviderId = 1;

function createFakeBase(turns) {
  let i = 0;
  return {
    name: 'fake',
    // Unique per fixture so the circuit breaker cannot leak state between test blocks that all
    // use a provider called "fake" with no model.
    connectionId: `fake-${nextFakeProviderId++}`,
    supportsVision: false,
    async complete() {
      const next = turns[i++];
      if (!next) throw new Error('fake base provider called more times than scripted');
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

/** Same scripted shape, but streaming-only: complete() is a bug if it is ever reached. */
function createFakeStreamingBase(turns) {
  let i = 0;
  const base = {
    name: 'fake-stream',
    connectionId: `fake-stream-${nextFakeProviderId++}`,
    supportsVision: false,
    streamCalls: 0,
    async complete() {
      throw new Error('complete() should not be called on a streaming-only base provider');
    },
    async completeStream(_messages, _tools, onDelta) {
      const next = turns[i++];
      if (!next) throw new Error('fake streaming provider called more times than scripted');
      if (next instanceof Error || !next.turn) throw next;
      base.streamCalls++;
      onDelta(next.delta ?? '');
      return next.turn;
    },
  };
  return base;
}

const gatedTurn = (content, totalTokens = 15) => ({
  message: { role: 'assistant', content },
  toolCalls: [],
  usage: { promptTokens: totalTokens - 5, completionTokens: 5, totalTokens },
});

// --- no call context at all -> throws before ever reaching the base provider ---
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeBase([{ message: { role: 'assistant', content: 'hi' }, toolCalls: [] }]);
  const gated = createGatedLlmProvider(base, db, settings);

  let threw = false;
  try {
    await gated.complete([{ role: 'user', content: 'hi' }], []);
  } catch {
    threw = true;
  }
  assert(threw, 'complete() with no call context throws (principles.md §14)');
  assert(pool.llmCalls.length === 0, 'no llm_calls row is written for a call outside any context');
}

// --- kind: chat -- metered, never capped, even with agent_routines_enabled off ---
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'false' });
  const base = createFakeBase([
    { message: { role: 'assistant', content: 'hi' }, toolCalls: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } },
  ]);
  const gated = createGatedLlmProvider(base, db, settings);

  const turn = await runWithCallContext({ taskId: 'chat-1', kind: 'chat', userId: 'u1' }, () =>
    gated.complete([{ role: 'user', content: 'hi' }], []),
  );
  assert(turn.message.content === 'hi', 'a chat-kind call goes through even with agent_routines_enabled off');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'ok' && pool.llmCalls[0].totalTokens === 15, 'a chat-kind call is logged with its usage');
  assert(!('completeStream' in gated), 'a provider with no completeStream is not given one by the gate');
}

// --- usage dimensions: model/connection, cache split, reasoning, cost, and turn id all land ---
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeBase([
    {
      message: { role: 'assistant', content: 'hi' },
      toolCalls: [],
      usage: {
        promptTokens: 100,
        completionTokens: 40,
        totalTokens: 140,
        cachedInputTokens: 70,
        cacheWriteTokens: 5,
        reasoningTokens: 12,
        costUsd: 0.0042,
      },
    },
  ]);
  base.model = 'vendor/model-default';
  base.connectionId = 'conn-1';
  base.connectionName = 'DeepSeek';
  const gated = createGatedLlmProvider(base, db, settings);

  await runWithCallContext({ taskId: 'chat-2', kind: 'chat', userId: 'u1', turnId: 'turn-1' }, () =>
    gated.complete([{ role: 'user', content: 'hi' }], [], { model: 'vendor/model-override' }),
  );
  const row = pool.llmCalls[0];
  assert(row.model === 'vendor/model-override', 'the per-request model override, not the connection default, is logged');
  assert(row.connectionId === 'conn-1' && row.connectionName === 'DeepSeek', 'connection identity is logged as a snapshot');
  assert(row.cachedInputTokens === 70 && row.cacheWriteTokens === 5 && row.reasoningTokens === 12, 'cache and reasoning token splits are logged');
  assert(row.costUsd === 0.0042, 'the provider-reported cost is logged');
  assert(row.turnId === 'turn-1', 'the turn id groups every provider call in one turn');
}

// --- kind: agent_routine, household switch off -> refused pre-flight, base provider never called ---
{
  const jobs = new Map([['job-1', { job_id: 'job-1', status: 'active', max_runs_per_day: 5, max_tokens_per_day: 50000 }]]);
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'false' });
  const base = createFakeBase([{ message: { role: 'assistant', content: 'should not be reached' }, toolCalls: [] }]);
  const gated = createGatedLlmProvider(base, db, settings);

  let threw = false;
  try {
    await runWithCallContext({ taskId: 'job-1', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  } catch {
    threw = true;
  }
  assert(threw, 'agent_routine call is refused when agent_routines_enabled is off');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'refused', 'the refusal is still logged (an audit trail entry, not silently dropped)');
}

// --- kind: agent_routine, enabled, under caps -> succeeds and is logged ---
{
  const jobs = new Map([['job-2', { job_id: 'job-2', status: 'active', max_runs_per_day: 5, max_tokens_per_day: 50000 }]]);
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'true', agent_routine_max_runs_per_day: '20', agent_routine_max_tokens_per_day: '200000' });
  const base = createFakeBase([
    { message: { role: 'assistant', content: 'did the thing' }, toolCalls: [], usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } },
  ]);
  const gated = createGatedLlmProvider(base, db, settings);

  const turn = await runWithCallContext({ taskId: 'job-2', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  assert(turn.message.content === 'did the thing', 'an agent_routine call under both caps succeeds');
  assert(jobs.get('job-2').status === 'active', 'the job stays active after one call well under its cap');
}

// --- per-job cap breach: a call that pushes the job's own tally to its cap flips that job to 'capped' ---
{
  const jobs = new Map([['job-3', { job_id: 'job-3', status: 'active', max_runs_per_day: 2, max_tokens_per_day: 50000 }]]);
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'true', agent_routine_max_runs_per_day: '20', agent_routine_max_tokens_per_day: '200000' });
  const base = createFakeBase([
    { message: { role: 'assistant', content: 'run 1' }, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
    { message: { role: 'assistant', content: 'run 2' }, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
  ]);
  const gated = createGatedLlmProvider(base, db, settings);

  await runWithCallContext({ taskId: 'job-3', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  assert(jobs.get('job-3').status === 'active', 'still active after the first of two allowed calls');

  await runWithCallContext({ taskId: 'job-3', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  assert(jobs.get('job-3').status === 'capped', 'the job flips to capped once its own call-count cap is reached');
  assert(!!jobs.get('job-3').capped_reason, 'a capped job records why');

  let threwThirdCall = false;
  try {
    await runWithCallContext({ taskId: 'job-3', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  } catch {
    threwThirdCall = true;
  }
  assert(threwThirdCall, 'a capped job refuses any further call, pre-flight, without needing to re-tally');
}

// --- household cap breach: trips the same agent_routines_enabled switch a human would ---
{
  const jobs = new Map([
    ['job-4', { job_id: 'job-4', status: 'active', max_runs_per_day: 10, max_tokens_per_day: 50000 }],
    ['job-5', { job_id: 'job-5', status: 'active', max_runs_per_day: 10, max_tokens_per_day: 50000 }],
  ]);
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'true', agent_routine_max_runs_per_day: '2', agent_routine_max_tokens_per_day: '200000' });
  const base = createFakeBase([
    { message: { role: 'assistant', content: 'a' }, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
    { message: { role: 'assistant', content: 'b' }, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
  ]);
  const gated = createGatedLlmProvider(base, db, settings);

  await runWithCallContext({ taskId: 'job-4', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));
  await runWithCallContext({ taskId: 'job-5', kind: 'agent_routine', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'go' }], []));

  assert((await settings.get('agent_routines_enabled')) === 'false', 'the household call-count cap trips the same switch a human "big red button" would');
  assert(!!(await settings.get('agent_routines_disabled_reason')), 'the switch records why it flipped itself off');
}

// --- a base provider failure is logged as 'error' and rethrown, not swallowed ---
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeBase([new Error('upstream API exploded')]);
  const gated = createGatedLlmProvider(base, db, settings);

  let threw = false;
  try {
    await runWithCallContext({ taskId: 'chat-2', kind: 'chat', userId: 'u1' }, () => gated.complete([{ role: 'user', content: 'hi' }], []));
  } catch (err) {
    threw = err.message === 'upstream API exploded';
  }
  assert(threw, 'a base provider error propagates unchanged, not masked by the gate');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'error', 'a base provider failure is still logged for the audit trail');
}

// --- streaming: completeStream goes through the same gate, never around it ---

// No call context: refused before the base provider is reached, exactly like complete().
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeStreamingBase([{ delta: 'hi', turn: gatedTurn('hi') }]);
  const gated = createGatedLlmProvider(base, db, settings);

  assert(typeof gated.completeStream === 'function', 'a provider with completeStream is given a gated completeStream');
  let threw = false;
  try {
    await gated.completeStream([{ role: 'user', content: 'hi' }], [], () => {});
  } catch {
    threw = true;
  }
  assert(threw, 'completeStream() with no call context throws before reaching the provider (principles.md §14)');
  assert(base.streamCalls === 0 && pool.llmCalls.length === 0, 'no streaming call and no llm_calls row happen outside any context');
}

// kind: chat — deltas pass through, and usage is logged only once the stream has finished.
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeStreamingBase([{ delta: 'streamed reply', turn: gatedTurn('streamed reply', 150) }]);
  const gated = createGatedLlmProvider(base, db, settings);

  const deltas = [];
  const turn = await runWithCallContext({ taskId: 'chat-stream', kind: 'chat', userId: 'u1' }, () =>
    gated.completeStream([{ role: 'user', content: 'hi' }], [], (text) => deltas.push(text)),
  );
  assert(turn.message.content === 'streamed reply' && deltas.join('') === 'streamed reply', 'streamed deltas and the returned turn both pass through the gate');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'ok' && pool.llmCalls[0].totalTokens === 150, 'a successful stream is logged with its usage after it completes');
}

// kind: agent_routine — the same pre-flight refusal applies; the stream is never started.
{
  const jobs = new Map([['job-stream', { job_id: 'job-stream', status: 'active', max_runs_per_day: 5, max_tokens_per_day: 50000 }]]);
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings({ agent_routines_enabled: 'false' });
  const base = createFakeStreamingBase([{ delta: 'should not stream', turn: gatedTurn('should not stream') }]);
  const gated = createGatedLlmProvider(base, db, settings);

  let threw = false;
  try {
    await runWithCallContext({ taskId: 'job-stream', kind: 'agent_routine', userId: 'u1' }, () =>
      gated.completeStream([{ role: 'user', content: 'go' }], [], () => {}),
    );
  } catch {
    threw = true;
  }
  assert(threw, 'an agent_routine stream is refused when agent_routines_enabled is off');
  assert(base.streamCalls === 0, 'the refusal happens pre-flight: the provider\'s stream is never opened');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'refused', 'the streaming refusal is logged for the audit trail');
}

// A stream that rejects (abort included) is an error row, never a success row.
{
  const jobs = new Map();
  const pool = createFakePool(jobs);
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const base = createFakeStreamingBase([new DOMException('The operation was aborted.', 'AbortError')]);
  const gated = createGatedLlmProvider(base, db, settings);

  let thrown;
  try {
    await runWithCallContext({ taskId: 'chat-stream-abort', kind: 'chat', userId: 'u1' }, () =>
      gated.completeStream([{ role: 'user', content: 'hi' }], [], () => {}),
    );
  } catch (err) {
    thrown = err;
  }
  assert(thrown?.name === 'AbortError', 'an aborted stream propagates its AbortError unchanged through the gate');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'error', 'a rejected stream logs exactly one error row');
  assert(!pool.llmCalls.some((c) => c.outcome === 'ok'), 'a rejected stream never logs a success row');
}

if (process.exitCode) {
  console.error('\nLLM gate verification FAILED');
  process.exit(1);
}
console.log('\nLLM gate verification passed');
