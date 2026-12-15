// Proves the grounded-research side of the web plugin end to end: registration from the grounding
// store, per-call resolution of the active row (including the two actionable failure paths), the
// Interactions API request shape, and both documented response shapes parsed into
// { answer, sources, searchQueries }. Same approach as verify-web-search.mjs — the real compiled
// provider and tool, with globalThis.fetch stubbed at the one true I/O boundary.

import { info, registerTools } from '../dist/index.js';
import { createGeminiGroundingProvider } from '../dist/geminiGroundingProvider.js';
import { createDeepResearchTool } from '../dist/deepResearchTool.js';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

assert(info.id === 'web', 'info.id is unchanged, so the loader still treats this as the web plugin');

// `read_url` registers with no credential at all (it needs none), so "no tools" is never the right
// assertion any more — these count deep_research specifically, which is what this script is about.

// --- no grounding store and no search key means no deep_research ---
{
  const deps = {
    secrets: { async resolve() { return undefined; } },
    settings: { async get() { return undefined; } },
  };
  const tools = await registerTools(deps);
  assert(!tools.some((t) => t.definition.name === 'deep_research'), 'registerTools registers no deep_research without a grounding credential');
  assert(tools.some((t) => t.definition.name === 'read_url'), 'read_url registers anyway, because it needs no credential');
}

// --- a grounding store without the shared key stays unregistered ---
{
  const deps = {
    secrets: { async resolve() { return undefined; } },
    settings: { async get() { return undefined; } },
    groundingConnections: { async resolveActive() { return undefined; } },
  };
  const tools = await registerTools(deps);
  assert(!tools.some((t) => t.definition.name === 'deep_research'), 'a grounding store without its shared key does not advertise deep_research');
}

// --- a grounding store registers deep_research independently of search keys ---
{
  let active;
  const deps = {
    secrets: { async resolve(name) { return name === 'gemini_api_key' ? 'fake-gemini-key' : undefined; } },
    settings: { async get() { return undefined; } },
    groundingConnections: { async resolveActive() { return active; } },
  };
  const tools = await registerTools(deps);
  assert(tools.filter((t) => t.definition.name === 'deep_research').length === 1, 'a grounding store plus its shared key registers deep_research');

  const registry = createToolRegistry(tools);
  assert(registry.definitions().some((d) => d.name === 'deep_research'), 'deep_research is registered');
  assert(!registry.definitions().some((d) => d.name === 'web_search'), 'web_search stays absent without its own key');

  const tool = registry.get('deep_research');
  const ctx = { userId: 'x', db: undefined };

  // No active row: the handler must say what to do, not fail cryptically.
  active = undefined;
  let message = '';
  try { await tool.handler({ query: 'q' }, ctx); } catch (err) { message = String(err?.message ?? err); }
  assert(message.includes('No active grounding connection'), 'no active row produces an actionable error');

  // Active row without the shared credential: same contract, naming the credential.
  active = { id: 'g1', name: 'Research', kind: 'gemini-grounding', model: 'gemini-3.8-flash', apiKey: null };
  message = '';
  try { await tool.handler({ query: 'q' }, ctx); } catch (err) { message = String(err?.message ?? err); }
  assert(message.includes('gemini_api_key'), 'an unconfigured shared credential is named in the error');

  // Active row with a key: the row's own model reaches the provider, per call.
  const originalFetch = globalThis.fetch;
  let capturedBody;
  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Grounded answer.' }] }] };
      },
    };
  };
  try {
    active = { id: 'g2', name: 'Research (Argon)', kind: 'gemini-grounding', model: 'gemini-4-argon', apiKey: 'fake-key' };
    const result = await tool.handler({ query: 'best robot vacuum' }, ctx);
    assert(result.answer === 'Grounded answer.', 'the active row resolves into a working provider');
    assert(capturedBody.model === 'gemini-4-argon', 'the model comes from the active row, not a constant');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- the active row's kind selects the provider: an exa row dispatches to Exa /answer ---
{
  const active = { id: 'g-exa', name: 'Research (Exa)', kind: 'exa', model: 'exa', apiKey: 'fake-exa-key' };
  const deps = {
    secrets: { async resolve(name) { return name === 'exa_api_key' ? 'fake-exa-key' : undefined; } },
    settings: { async get() { return undefined; } },
    groundingConnections: { async resolveActive() { return active; } },
  };
  const tools = await registerTools(deps);
  assert(tools.some((t) => t.definition.name === 'deep_research'), 'an exa_api_key alone is enough to register deep_research');
  assert(tools.some((t) => t.definition.name === 'web_search'), 'and it also makes Exa available as the third search provider');
  const tool = createToolRegistry(tools).get('deep_research');

  const originalFetch = globalThis.fetch;
  let capturedUrl;
  let capturedBody;
  globalThis.fetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return { answer: 'Exa says hi.', citations: [{ title: 'Exa', url: 'https://exa.example/x' }] };
      },
    };
  };
  try {
    const result = await tool.handler({ query: 'research this' }, { userId: 'x', db: undefined });
    assert(capturedUrl === 'https://api.exa.ai/answer', 'an exa row dispatches to Exa /answer');
    assert(capturedBody.model === 'exa', "Exa's model comes from the row");
    assert(result.answer === 'Exa says hi.', 'the Exa answer is returned');
    assert(result.sources[0].url === 'https://exa.example/x', 'Exa citations map to sources');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- request shape: POST to the Interactions endpoint with google_search and the key as a header ---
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
          steps: [
            { type: 'google_search_call', arguments: { queries: ['robot vacuum pet hair', 'robot vacuum hardwood'] } },
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: 'The best value is model A. Model B is better on hardwood.',
                  annotations: [
                    { type: 'url_citation', url: 'https://example.com/a', title: 'example.com' },
                    { type: 'url_citation', url: 'https://example.com/b', title: 'example.org' },
                    { type: 'url_citation', url: 'https://example.com/a', title: 'example.com' },
                  ],
                },
              ],
            },
          ],
        };
      },
    };
  };
  try {
    const provider = createGeminiGroundingProvider('fake-gemini-key');
    const result = await provider.research('best robot vacuum for pet hair');

    const body = JSON.parse(captured.init.body);
    assert(captured.url === 'https://generativelanguage.googleapis.com/v1beta/interactions', 'the Interactions endpoint is used');
    assert(captured.init.method === 'POST', 'the request is a POST');
    assert(captured.init.headers['x-goog-api-key'] === 'fake-gemini-key', 'the key is sent as x-goog-api-key, not in the URL');
    assert(captured.init.headers['Api-Revision'] === '2026-05-20', 'the pinned API revision is sent');
    assert(body.model === 'gemini-3.8-flash', 'the documented default is used when no model is supplied');
    assert(JSON.stringify(body.tools) === JSON.stringify([{ type: 'google_search' }]), 'the google_search tool is enabled');
    assert(body.input === 'best robot vacuum for pet hair', 'the query is passed through as input');

    assert(result.answer.startsWith('The best value is model A.'), 'the model_output text becomes the answer');
    assert(result.sources.length === 2, 'duplicate citation urls are deduped');
    assert(result.sources[0].url === 'https://example.com/a' && result.sources[1].url === 'https://example.com/b', 'sources keep their order');
    assert(result.searchQueries.length === 2 && result.searchQueries[0] === 'robot vacuum pet hair', 'the google_search_call queries are surfaced');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- legacy candidates/groundingMetadata shape still parses ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        candidates: [
          {
            content: { parts: [{ text: 'Legacy answer.' }] },
            groundingMetadata: {
              webSearchQueries: ['legacy query'],
              groundingChunks: [{ web: { uri: 'https://legacy.example/x', title: 'legacy.example' } }],
            },
          },
        ],
      };
    },
  });
  try {
    const result = await createGeminiGroundingProvider('k').research('q');
    assert(result.answer === 'Legacy answer.', 'the older candidates shape still yields an answer');
    assert(result.sources[0]?.url === 'https://legacy.example/x', 'the older groundingChunks shape still yields sources');
    assert(result.searchQueries[0] === 'legacy query', 'the older webSearchQueries shape is still surfaced');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- failures are visible, not a silent empty answer ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 429, async text() { return 'quota exceeded'; }, async json() { return {}; } });
  try {
    let message = '';
    try {
      await createGeminiGroundingProvider('k').research('q');
    } catch (err) {
      message = String(err?.message ?? err);
    }
    assert(message.includes('429') && message.includes('quota exceeded'), 'a non-ok response throws with the status and body');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { steps: [] }; } });
  try {
    let threw = false;
    try {
      await createGeminiGroundingProvider('k').research('q');
    } catch {
      threw = true;
    }
    assert(threw, 'a response with no answer text throws instead of returning a silently empty answer');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- a capacity failure on the active grounding row falls back to the configured row ---
{
  const gemini = { id: 'fg-gem', name: 'Research (Gemini)', kind: 'gemini-grounding', model: 'gemini-3.8-flash', apiKey: 'fake-gemini' };
  const exa = { id: 'fg-exa', name: 'Research (Exa)', kind: 'exa', model: 'exa', apiKey: 'fake-exa' };
  const deps = {
    secrets: {
      async resolve(name) {
        if (name === 'gemini_api_key') return 'fake-gemini';
        if (name === 'exa_api_key') return 'fake-exa';
        return undefined;
      },
    },
    settings: {
      async get(key) { return key === 'fallback_grounding_connection_id' ? 'fg-exa' : undefined; },
    },
    groundingConnections: {
      async resolveActive() { return gemini; },
      async resolveById(id) { return id === 'fg-exa' ? exa : undefined; },
    },
  };
  const tool = createToolRegistry(await registerTools(deps)).get('deep_research');

  const originalFetch = globalThis.fetch;
  let geminiCalls = 0;
  let exaCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('generativelanguage')) {
      geminiCalls += 1;
      return { ok: false, status: 429, async text() { return 'RESOURCE_EXHAUSTED quota exceeded'; } };
    }
    exaCalls += 1;
    return {
      ok: true,
      status: 200,
      async json() { return { answer: 'Exa backup answer.', citations: [{ title: 'E', url: 'https://e.example/x' }] }; },
    };
  };
  try {
    const result = await tool.handler({ query: 'q' }, { userId: 'x', db: undefined });
    assert(geminiCalls === 1 && exaCalls === 1, 'a 429 on the active grounding row tries the fallback once');
    assert(result.answer === 'Exa backup answer.', 'the fallback answer is returned');
    assert(result.provider === 'Research (Exa)', 'the result names the row that actually answered');

    const second = await tool.handler({ query: 'q2' }, { userId: 'x', db: undefined });
    assert(geminiCalls === 1, 'a second call inside the quota cooldown does not retry the failed row');
    assert(exaCalls === 2 && second.provider === 'Research (Exa)', 'the fallback answers again without paying the failed round trip');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- a request-shape error on the active grounding row is surfaced, not failed over ---
{
  const gemini = { id: 'fg-gem-400', name: 'Research (Gemini)', kind: 'gemini-grounding', model: 'not-a-model', apiKey: 'fake-gemini' };
  const exa = { id: 'fg-exa-400', name: 'Research (Exa)', kind: 'exa', model: 'exa', apiKey: 'fake-exa' };
  const deps = {
    secrets: {
      async resolve(name) {
        if (name === 'gemini_api_key') return 'fake-gemini';
        if (name === 'exa_api_key') return 'fake-exa';
        return undefined;
      },
    },
    settings: {
      async get(key) { return key === 'fallback_grounding_connection_id' ? 'fg-exa-400' : undefined; },
    },
    groundingConnections: {
      async resolveActive() { return gemini; },
      async resolveById(id) { return id === 'fg-exa-400' ? exa : undefined; },
    },
  };
  const tool = createToolRegistry(await registerTools(deps)).get('deep_research');

  const originalFetch = globalThis.fetch;
  let exaCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('generativelanguage')) {
      return { ok: false, status: 400, async text() { return 'model not found'; } };
    }
    exaCalls += 1;
    return { ok: true, status: 200, async json() { return { answer: 'should not be reached', citations: [] }; } };
  };
  try {
    let threw = false;
    try {
      await tool.handler({ query: 'q' }, { userId: 'x', db: undefined });
    } catch {
      threw = true;
    }
    assert(threw, 'a 400 on the active grounding row is thrown rather than failed over');
    assert(exaCalls === 0, 'the fallback is not called for a request-shape error');
  } finally {
    globalThis.fetch = originalFetch;
  }
}
{
  let seen = null;
  let resolutions = 0;
  const tool = createDeepResearchTool(async () => {
    resolutions += 1;
    return {
      async research(query) {
        seen = query;
        return { query, answer: 'a', sources: [], searchQueries: [] };
      },
    };
  });

  let threw = false;
  try {
    await tool.handler({}, { userId: 'x', db: undefined });
  } catch {
    threw = true;
  }
  assert(threw, 'deep_research requires a non-empty query argument');
  assert(resolutions === 0, 'an invalid argument never resolves a provider');

  let blankThrew = false;
  try {
    await tool.handler({ query: '   ' }, { userId: 'x', db: undefined });
  } catch {
    blankThrew = true;
  }
  assert(blankThrew, 'a whitespace-only query is rejected');

  const result = await tool.handler({ query: '  best robot vacuum  ' }, { userId: 'x', db: undefined });
  assert(seen === 'best robot vacuum', 'the query is trimmed before it reaches the provider');
  assert(result.answer === 'a', 'the provider result is returned untouched');
  assert(resolutions === 1, 'the provider is resolved per call, not at tool construction');
}
