// Proves the LLM circuit breaker and capacity failover: a quota/429 primary opens the breaker and
// the configured fallback answers, a request-shape error does not, a user abort never falls over,
// each attempt writes its own llm_calls row with the right identity, a stream only fails over
// before its first delta, and the fallback uses its own model rather than the caller's override.

import { createGatedLlmProvider } from '../dist/io/llm/llmGate.js';
import { ProviderError } from '../dist/io/llm/providerError.js';
import { __resetBreakerStateForTests, __setBreakerClockForTests } from '../dist/io/llm/llmBreaker.js';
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

function createFakePool() {
  const llmCalls = [];
  return {
    llmCalls,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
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
          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

function okTurn(content, usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 }) {
  return { message: { role: 'assistant', content }, toolCalls: [], usage };
}

function createProvider({ name, connectionId, model, error, turn, stream }) {
  const calls = { complete: 0, stream: 0, lastOptions: undefined };
  const provider = {
    name,
    connectionId,
    connectionName: connectionId,
    model,
    supportsVision: false,
    calls,
    async complete(_messages, _tools, options) {
      calls.complete += 1;
      calls.lastOptions = options;
      if (error) throw error;
      return turn ?? okTurn(`${name} answered`);
    },
  };
  if (stream) {
    provider.completeStream = async (_messages, _tools, onDelta, options) => {
      calls.stream += 1;
      calls.lastOptions = options;
      return stream(onDelta);
    };
  }
  return provider;
}

const quotaError = () => new ProviderError('OpenAI-compatible API error 429: RESOURCE_EXHAUSTED', {
  status: 429,
  provider: 'openai-compatible',
  detail: 'RESOURCE_EXHAUSTED quota exceeded',
});

const shapeError = () => new ProviderError('OpenAI-compatible API error 400: bad tool schema', {
  status: 400,
  provider: 'openai-compatible',
  detail: 'bad tool schema',
});

async function withContext(fn) {
  return runWithCallContext({ taskId: 'chat-fallback', kind: 'chat', userId: 'u1', turnId: 'turn-1' }, fn);
}

let now = 1_000_000;
__setBreakerClockForTests(() => now);

// --- quota failure: fallback answers, both attempts are attributed ---
{
  __resetBreakerStateForTests();
  now = 1_000_000;
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({ name: 'gemini', connectionId: 'c-gemini', model: 'gemini-3.8-flash', error: quotaError() });
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-deepseek', model: 'deepseek-v4-flash' });

  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });
  const turn = await withContext(() => gated.complete([{ role: 'user', content: 'hi' }], []));

  assert(turn.message.content === 'deepseek answered', 'the fallback answer is returned');
  assert(primary.calls.complete === 1 && fallback.calls.complete === 1, 'the primary was tried once, then the fallback once');
  const rows = pool.llmCalls;
  assert(rows.length === 2, 'each attempt wrote its own llm_calls row');
  assert(rows[0].outcome === 'error' && rows[0].connectionId === 'c-gemini', 'the failed primary row is attributed to the primary');
  assert(rows[1].outcome === 'ok' && rows[1].connectionId === 'c-deepseek', 'the success row is attributed to the fallback');
}

// --- the breaker opens: the next call skips the primary entirely ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({ name: 'gemini', connectionId: 'c-breaker', model: 'gemini-3.8-flash', error: quotaError() });
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-breaker-fallback', model: 'deepseek-v4-flash' });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  await withContext(() => gated.complete([{ role: 'user', content: 'first' }], []));
  assert(primary.calls.complete === 1, 'the first call tries the primary before the breaker opens');

  await withContext(() => gated.complete([{ role: 'user', content: 'again' }], []));
  assert(primary.calls.complete === 1, 'an open breaker does not call the primary again');
  assert(fallback.calls.complete === 2, 'the fallback answers both calls');
  assert(
    pool.llmCalls.filter((row) => row.connectionId === 'c-breaker').length === 1,
    'the skipped primary writes no phantom row',
  );
}

// --- cooldown: after the window, the primary is probed once and can close the breaker ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  let primaryErrors = true;
  const primary = {
    ...createProvider({ name: 'gemini', connectionId: 'c-gemini-probe', model: 'gemini-3.8-flash' }),
    async complete() {
      primary.calls.complete += 1;
      if (primaryErrors) throw quotaError();
      return okTurn('primary recovered');
    },
  };
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-deepseek-probe', model: 'deepseek-v4-flash' });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  await withContext(() => gated.complete([{ role: 'user', content: 'first' }], []));
  assert(primary.calls.complete === 1, 'the primary was tried before the breaker opened');

  now += 16 * 60_000; // past the 15-minute quota cooldown
  primaryErrors = false;
  const turn = await withContext(() => gated.complete([{ role: 'user', content: 'second' }], []));
  assert(primary.calls.complete === 2, 'after the cooldown the primary gets one probe');
  assert(turn.message.content === 'primary recovered', 'a successful probe closes the breaker');
}

// --- a request-shape error is surfaced, never hidden behind the fallback ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({ name: 'gemini', connectionId: 'c-shape', model: 'gemini-3.8-flash', error: shapeError() });
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-shape-fallback', model: 'deepseek-v4-flash' });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  let threw = false;
  try {
    await withContext(() => gated.complete([{ role: 'user', content: 'bad' }], []));
  } catch {
    threw = true;
  }
  assert(threw, 'a 400 is thrown rather than failed over');
  assert(fallback.calls.complete === 0, 'the fallback is not called for a request-shape error');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'error', 'only the primary error row is written');
}

// --- a user abort is never failed over ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const primary = createProvider({ name: 'gemini', connectionId: 'c-abort', model: 'gemini-3.8-flash', error: abort });
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-abort-fallback', model: 'deepseek-v4-flash' });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  let threw = false;
  try {
    await withContext(() => gated.complete([{ role: 'user', content: 'stop' }], []));
  } catch {
    threw = true;
  }
  assert(threw, 'the abort propagates');
  assert(fallback.calls.complete === 0, 'Stop never re-runs the turn on another provider');
}

// --- the fallback uses its own model, not the caller's per-request override ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({ name: 'gemini', connectionId: 'c-model', model: 'gemini-3.8-flash', error: quotaError() });
  const fallback = createProvider({ name: 'deepseek', connectionId: 'c-model-fallback', model: 'deepseek-v4-flash' });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  await withContext(() => gated.complete([{ role: 'user', content: 'use a big model' }], [], { model: 'gemini-4-argon' }));
  assert(primary.calls.lastOptions.model === 'gemini-4-argon', 'the primary keeps the caller override');
  assert(fallback.calls.lastOptions.model === undefined, "the fallback drops the caller's model override");
  assert(
    pool.llmCalls.some((row) => row.outcome === 'ok' && row.model === 'deepseek-v4-flash'),
    "the fallback's success row records its own model",
  );
}

// --- streams fail over only before the first delta ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({
    name: 'gemini',
    connectionId: 'c-stream',
    model: 'gemini-3.8-flash',
    stream: async () => { throw quotaError(); },
  });
  const fallback = createProvider({
    name: 'deepseek',
    connectionId: 'c-stream-fallback',
    model: 'deepseek-v4-flash',
    stream: async (onDelta) => { onDelta('fallback stream'); return okTurn('fallback stream'); },
  });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  const deltas = [];
  const turn = await withContext(() => gated.completeStream([{ role: 'user', content: 'stream' }], [], (t) => deltas.push(t)));
  assert(turn.message.content === 'fallback stream', 'a pre-delta stream failure falls over');
  assert(deltas.join('') === 'fallback stream', 'the fallback stream reaches the caller');
  assert(primary.calls.stream === 1 && fallback.calls.stream === 1, 'one attempt each');
}

{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({
    name: 'gemini',
    connectionId: 'c-stream-partial',
    model: 'gemini-3.8-flash',
    stream: async (onDelta) => {
      onDelta('already shown');
      throw quotaError();
    },
  });
  const fallback = createProvider({
    name: 'deepseek',
    connectionId: 'c-stream-partial-fallback',
    model: 'deepseek-v4-flash',
    stream: async (onDelta) => { onDelta('should not appear'); return okTurn('should not appear'); },
  });
  const gated = createGatedLlmProvider(primary, db, settings, { resolveFallback: async () => fallback });

  let threw = false;
  try {
    await withContext(() => gated.completeStream([{ role: 'user', content: 'stream' }], [], () => {}));
  } catch {
    threw = true;
  }
  assert(threw, 'a post-delta stream failure is surfaced, not retried');
  assert(fallback.calls.stream === 0, 'no duplicate output is streamed from the fallback');
}

// --- no fallback configured: the primary error surfaces, breaker still opens ---
{
  __resetBreakerStateForTests();
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const settings = createFakeSettings();
  const primary = createProvider({ name: 'gemini', connectionId: 'c-no-fallback', model: 'gemini-3.8-flash', error: quotaError() });
  const gated = createGatedLlmProvider(primary, db, settings);

  let threw = false;
  try {
    await withContext(() => gated.complete([{ role: 'user', content: 'solo' }], []));
  } catch {
    threw = true;
  }
  assert(threw, 'without a fallback the primary error is thrown');
  assert(pool.llmCalls.length === 1 && pool.llmCalls[0].outcome === 'error', 'the failure is still recorded');

  let secondThrew = false;
  try {
    await withContext(() => gated.complete([{ role: 'user', content: 'solo again' }], []));
  } catch {
    secondThrew = true;
  }
  assert(secondThrew && primary.calls.complete === 1, 'the open breaker refuses the next call without reaching the provider');
  assert(
    pool.llmCalls.some((row) => row.outcome === 'refused' && /circuit-open/.test(String(row.reason))),
    'the refusal is recorded with its reason',
  );
}
