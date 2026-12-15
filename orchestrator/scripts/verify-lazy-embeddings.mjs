// Proves embeddings are an optional acceleration rather than a boot dependency.
//
// Why this exists: `createEmbeddingProvider` used to throw while the composition root was still
// assembling, so a household with no Voyage key could not start at all — every boot crashed the
// process (`main().catch` exits 1) even though chat, notes and lexical document search never touch
// embeddings. This locks in the replacement rule: construction is free, the first `embed()` is the
// only place configuration is validated, and the one failure a caller may degrade on is a distinct
// type rather than a message to match.
//
// Run: node orchestrator/scripts/verify-lazy-embeddings.mjs   (after `npm run build`)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createEmbeddingProvider,
  createLazyEmbeddingProvider,
  embedOrNull,
  isEmbeddingsUnavailable,
} from '../dist/io/embeddings/index.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

async function rejection(promise) {
  try {
    await promise;
    return null;
  } catch (err) {
    return err;
  }
}

// --- 1. constructing with no configuration at all is not a failure -------------------------
{
  const provider = createEmbeddingProvider({});
  assert(provider.name === 'unconfigured', 'a deployment with no provider reports itself as unconfigured');
  assert(provider.dimension === 0, 'and reports no dimension rather than inventing one');
  const err = await rejection(provider.embed(['hello']));
  assert(isEmbeddingsUnavailable(err), 'the first embed() is where missing configuration is reported');
  assert(
    String(err?.message).includes('DIBBLER_EMBEDDINGS_PROVIDER'),
    'and the message names the variable to set',
  );
}

// --- 2. provider configured, key absent: the fresh-install case ---------------------------
// This is the exact shape that used to crash the process during createModelRuntime, before the
// HTTP listener existed. It must now construct silently and fail only when something embeds.
{
  const provider = createEmbeddingProvider({
    DIBBLER_EMBEDDINGS_PROVIDER: 'voyage',
    DIBBLER_EMBEDDINGS_MODEL: 'voyage-4',
    DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION: '2048',
  });
  assert(provider.name === 'voyage', 'a configured provider reports its name before the first call');
  assert(provider.dimension === 2048, 'and the dimension the deployment asked for');
  assert(provider.embed !== undefined, 'constructing it does not throw and does not reach the network');
}

// --- 3. an unrecognised provider is the same class of failure -----------------------------
{
  const provider = createEmbeddingProvider({
    DIBBLER_EMBEDDINGS_PROVIDER: 'someone-elses-api',
    DIBBLER_EMBEDDINGS_MODEL: 'm',
    DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION: '8',
    DIBBLER_EMBEDDINGS_API_KEY: 'key',
  });
  const err = await rejection(provider.embed(['x']));
  assert(isEmbeddingsUnavailable(err), 'an unrecognised provider is reported as unavailable, not as a network failure');
  assert(String(err?.message).includes('unrecognized'), 'and says the value was not recognised');
}

// --- 4. no key means no outbound call, not a call that fails ------------------------------
// A lazy wrapper that built eagerly and then let the adapter 401 would look fine at boot and still
// be wrong: the whole point is that a keyless install never tries. Replacing fetch is the cheapest
// way to prove the adapter was never constructed.
{
  const realFetch = globalThis.fetch;
  let touched = false;
  globalThis.fetch = () => {
    touched = true;
    throw new Error('network touched');
  };
  try {
    const provider = createEmbeddingProvider({
      DIBBLER_EMBEDDINGS_PROVIDER: 'voyage',
      DIBBLER_EMBEDDINGS_MODEL: 'voyage-4',
      DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION: '2048',
      DIBBLER_EMBEDDINGS_API_KEY: '',
    });
    const err = await rejection(provider.embed(['x']));
    assert(isEmbeddingsUnavailable(err), 'an empty key fails as unavailable');
    assert(!touched, 'and no outbound request is made while the configuration is absent');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// --- 5. the deferred credential read retries, so a key added later works ------------------
{
  let calls = 0;
  let key = '';
  const lazy = createLazyEmbeddingProvider({
    build: async () => {
      calls += 1;
      if (!key) throw new Error('no key yet');
      return {
        name: 'fake',
        dimension: 2,
        embed: async (texts) => texts.map(() => [1, 0]),
      };
    },
  });

  assert(calls === 0, 'the lazy provider builds nothing until the first embed()');
  const first = await rejection(lazy.embed(['a']));
  assert(first !== null && calls === 1, 'the first embed() attempts the build once');
  key = 'now-present';
  const vectors = await lazy.embed(['a']);
  assert(calls === 2, 'a failed build is not cached — the next call retries');
  assert(vectors.length === 1 && vectors[0].length === 2, 'and a successful retry returns real vectors');
  await lazy.embed(['b']);
  assert(calls === 2, 'a successful build is cached, so later calls do not rebuild');
}

// --- 6. concurrent first calls share one build -------------------------------------------
{
  let calls = 0;
  const lazy = createLazyEmbeddingProvider({
    build: async () => {
      calls += 1;
      return { name: 'fake', dimension: 1, embed: async (texts) => texts.map(() => [0]) };
    },
  });
  await Promise.all([lazy.embed(['a']), lazy.embed(['b'])]);
  assert(calls === 1, 'two embeds racing at boot share one build rather than constructing twice');
}

// --- 7. the degrade decision is narrow ---------------------------------------------------
{
  // The class identity is what matters, not the name string: use the real factory for the
  // configuration case and an ordinary Error for the transient one.
  const keyless = createEmbeddingProvider({});
  const degraded = await embedOrNull(keyless, ['x']);
  assert(degraded.vectors === null && degraded.reason !== null, 'a configuration absence degrades to no vectors');
  assert(isEmbeddingsUnavailable(degraded.reason), 'and returns the reason so the caller can log it');

  const transient = {
    name: 'x',
    dimension: 1,
    embedDocuments: async () => { throw new Error('voyage 503'); },
    embedQuery: async () => { throw new Error('voyage 503'); },
    embed: async () => { throw new Error('voyage 503'); },
  };
  const thrown = await rejection(embedOrNull(transient, ['x']));
  assert(thrown !== null && thrown.message === 'voyage 503', 'a transient failure still propagates instead of being recorded as absent');
}

// --- 8. the two consumers that used to call embed() directly now use the shared path ------
const REPO = new URL('../..', import.meta.url).pathname;
for (const [label, relative] of [
  ['chat memory sync', 'orchestrator/src/orchestrator/chatMemorySync/run.ts'],
  ['document save', 'plugins/documents/src/saveDocument.ts'],
]) {
  const source = readFileSync(join(REPO, relative), 'utf8');
  assert(
    source.includes('embedBatchesOrNull('),
    `${label} goes through embedBatchesOrNull rather than calling the runtime unguarded`,
  );
  assert(!/deps\.embeddings\.embed\(/.test(source), `${label} no longer calls embeddings.embed() directly`);
}

// --- 9. boot wiring and the deployment shape ---------------------------------------------
// The provider being lazy is only half the claim: the composition root must not construct one, and
// compose must not refuse to start without an embeddings value. Both are one-line regressions that
// no unit test of the provider would catch.
{
  const boot = readFileSync(join(REPO, 'orchestrator/src/bootstrap/modelRuntime.ts'), 'utf8');
  assert(boot.includes('createEmbeddingSpaceService({'), 'the composition root wires the space runtime');
  assert(boot.includes('reconcileLegacySpaceFromEnv('), 'and reconciles the seeded space with the deployment env');
  assert(!/const embeddings = createEmbeddingProvider\(/.test(boot), 'and does not construct an adapter during boot');

  const compose = readFileSync(join(REPO, 'docker-compose.yml'), 'utf8');
  assert(
    !/\$\{DIBBLER_EMBEDDINGS_[A-Z_]+:\?/.test(compose),
    'compose does not refuse to start without an embeddings value',
  );
  assert(/\$\{DIBBLER_EMBEDDINGS_API_KEY:-\}/.test(compose), 'the Voyage key is optional in compose');
}

if (process.exitCode) {
  console.error('\nlazy embeddings verification FAILED');
  process.exit(1);
}
console.log('\nlazy embeddings verification passed');
