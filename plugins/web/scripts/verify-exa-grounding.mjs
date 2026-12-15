// Proves the Exa grounding adapter: request shape (endpoint, x-api-key, model from the row),
// answer/citation mapping with URL dedupe, and visible failures for a non-ok response or an
// answer-less body. The Gemini path is verify-deep-research.mjs; this is the second kind's wire.

import { createExaGroundingProvider } from '../dist/exaGroundingProvider.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- request shape and response mapping ---
{
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          requestId: 'req-1',
          answer: 'Exa says the answer is 42.',
          citations: [
            { title: 'Example A', url: 'https://example.com/a' },
            { url: 'https://example.com/b' },
            { title: 'Duplicate A', url: 'https://example.com/a' },
          ],
        };
      },
    };
  };
  try {
    const provider = createExaGroundingProvider('fake-exa-key');
    const result = await provider.research('what is the answer');

    const body = JSON.parse(captured.init.body);
    assert(captured.url === 'https://api.exa.ai/answer', 'the Exa /answer endpoint is used');
    assert(captured.init.method === 'POST', 'the request is a POST');
    assert(captured.init.headers['x-api-key'] === 'fake-exa-key', 'the key is sent as x-api-key');
    assert(body.query === 'what is the answer', 'the query is passed through');
    assert(body.model === 'exa', 'the default Exa model is exa');

    assert(result.answer === 'Exa says the answer is 42.', 'the answer is returned');
    assert(result.sources.length === 2, 'duplicate citation urls are deduped');
    assert(result.sources[1].title === 'https://example.com/b', 'a citation with no title falls back to its url');
    assert(result.searchQueries.length === 0, 'Exa does not expose search queries, so the list is honestly empty');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- the row's model reaches the request ---
{
  const originalFetch = globalThis.fetch;
  let capturedBody;
  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return { ok: true, status: 200, async json() { return { answer: 'ok', citations: [] }; } };
  };
  try {
    await createExaGroundingProvider('k', 'exa-research').research('q');
    assert(capturedBody.model === 'exa-research', "the connection row's model is sent to Exa");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- failures are visible ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 402,
    async text() { return 'out of credits'; },
  });
  try {
    let message = '';
    try {
      await createExaGroundingProvider('k').research('q');
    } catch (err) {
      message = String(err?.message ?? err);
    }
    assert(message.includes('402') && message.includes('out of credits'), 'a non-ok response throws with status and body');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { citations: [] }; } });
  try {
    let threw = false;
    try {
      await createExaGroundingProvider('k').research('q');
    } catch {
      threw = true;
    }
    assert(threw, 'a response with no answer text throws instead of returning an empty answer');
  } finally {
    globalThis.fetch = originalFetch;
  }
}
