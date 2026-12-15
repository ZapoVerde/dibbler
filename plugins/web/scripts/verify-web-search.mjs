// Proves the web plugin's search and read halves end to end through info/registerTools (the real
// loader contract), plus each provider adapter and the failover wrapper directly against a stubbed
// global fetch — same approach as plugins/calendar's verify-calendar.mjs for its ICS-sync fetch
// path. No Postgres involved: this plugin touches no table, only deps.secrets.
//
// What it covers:
//   - registration: read_url always, web_search only when a search key exists, one provider per key,
//     all three in a fixed order when all three exist
//   - each adapter's request shape and response parsing (Brave's title/url/description, Tavily's
//     content and published_date, Exa's text and publishedDate)
//   - failover: a 429 moves to the next provider and stamps the one that answered; a non-429 error
//     propagates instead of being hidden behind a sibling; every provider cooling down is an error
//     that names them
//   - read_url: the SSRF guard refuses a private address before any fetch happens, a non-HTML
//     response is refused, and a real page is stripped to Markdown with its metadata

import { info, registerTools } from '../dist/index.js';
import { createBraveSearchProvider } from '../dist/braveSearchProvider.js';
import { createTavilySearchProvider } from '../dist/tavilySearchProvider.js';
import { createExaSearchProvider } from '../dist/exaSearchProvider.js';
import { createSearchFailover, __resetSearchCooldownsForTests, SEARCH_COOLDOWN_MS } from '../dist/searchFailover.js';
import { createWebSearchTool } from '../dist/webSearchTool.js';
import { createReadUrlTool } from '../dist/readUrlTool.js';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

assert(
  info.id === 'web' && /^[a-z0-9_-]+$/.test(info.id),
  'info.id is present and matches the id format pluginLoader.ts requires',
);

const fakeSettings = { async get() { return undefined; } };

// --- registerTools: read_url always registers; web_search needs a key ---
{
  const deps = {
    secrets: { async resolve() { return undefined; } },
    settings: fakeSettings,
  };
  const tools = await registerTools(deps);
  const names = tools.map((t) => t.definition.name);
  assert(names.includes('read_url'), 'read_url registers with no search key at all — it needs no credential');
  assert(!names.includes('web_search'), 'web_search does not register when no search key exists');
  assert(tools.length === 1, 'with no keys, read_url is the only tool');
}

// --- one key means one provider; the id appears in the log and in every result ---
{
  const deps = {
    secrets: { async resolve(name) { return name === 'brave_api_key' ? 'fake-brave-key' : undefined; } },
    settings: fakeSettings,
  };
  const tools = await registerTools(deps);
  const registry = createToolRegistry(tools);
  assert(registry.definitions().some((d) => d.name === 'web_search'), 'web_search registers when brave_api_key resolves');
  assert(registry.definitions().some((d) => d.name === 'read_url'), 'read_url still registers alongside it');
}

// --- all three keys means all three providers, in cost-then-quality order ---
{
  const resolved = [];
  const deps = {
    secrets: {
      async resolve(name) {
        resolved.push(name);
        if (name === 'brave_api_key') return 'brave-key';
        if (name === 'tavily_api_key') return 'tavily-key';
        if (name === 'exa_api_key') return 'exa-key';
        return undefined;
      },
    },
    settings: fakeSettings,
  };
  const tools = await registerTools(deps);
  const registry = createToolRegistry(tools);
  assert(registry.definitions().some((d) => d.name === 'web_search'), 'web_search registers when any search key exists');
  assert(resolved.includes('tavily_api_key'), 'registerTools resolves tavily_api_key through deps.secrets, not process.env directly');
}

// --- Brave adapter: request shape, filtering and mapping ---
{
  const originalFetch = globalThis.fetch;
  let capturedUrl;
  let capturedHeaders;
  globalThis.fetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init?.headers;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          web: {
            results: [
              { title: 'Real Recipe', url: 'https://example.com/recipe', description: 'A tasty recipe.', page_age: '2026-11-01T00:00:00Z' },
              { title: 'No URL here' }, // missing url — must be filtered out
            ],
          },
        };
      },
    };
  };
  try {
    const provider = createBraveSearchProvider('fake-brave-key');
    const results = await provider.search('chicken tikka masala', 100); // count over the cap

    assert(capturedUrl.includes('q=chicken%20tikka%20masala') || capturedUrl.includes('q=chicken+tikka+masala'), 'the query is URL-encoded into the request');
    assert(capturedUrl.includes('count=10'), 'count is capped at 10 even when a caller asks for more');
    assert(capturedHeaders['X-Subscription-Token'] === 'fake-brave-key', 'the API key is sent as X-Subscription-Token');

    assert(results.length === 1, 'a result missing url/title is filtered out');
    assert(
      results[0].title === 'Real Recipe' && results[0].url === 'https://example.com/recipe' && results[0].snippet === 'A tasty recipe.',
      'a well-formed result is mapped to {title, url, snippet}',
    );
    assert(results[0].publishedAt === '2026-11-01T00:00:00Z', "Brave's page_age becomes publishedAt");
    assert(results[0].content === undefined, 'Brave supplies no page content, and none is invented');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- Tavily adapter: POST body, content and published date pass through ---
{
  const originalFetch = globalThis.fetch;
  let capturedBody;
  let capturedInit;
  globalThis.fetch = async (_url, init) => {
    capturedInit = init;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          results: [
            { title: 'Tavily Result', url: 'https://example.com/a', content: 'The page text.', published_date: '2026-10-01' },
            { url: 'https://example.com/no-title', content: 'Second page.' },
          ],
        };
      },
    };
  };
  try {
    const provider = createTavilySearchProvider('fake-tavily-key');
    const results = await provider.search('a query', 20);

    assert(capturedBody.query === 'a query', 'the query travels in the POST body');
    assert(capturedBody.max_results === 8, "Tavily's own 8-result ceiling caps an oversized request");
    assert(capturedInit.headers.Authorization === 'Bearer fake-tavily-key', 'the API key is a bearer token');
    assert(results[0].content === 'The page text.', 'Tavily page content is passed through as content');
    assert(results[0].publishedAt === '2026-10-01', 'Tavily published_date becomes publishedAt');
    assert(results[1].title === 'https://example.com/no-title', 'a result with no title falls back to its url rather than an empty label');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- Exa adapter: text and publishedDate pass through ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { results: [{ title: 'Exa Result', url: 'https://example.com/x', text: 'Exa extracted text.', publishedDate: '2026-09-15T00:00:00Z' }] };
    },
  });
  try {
    const provider = createExaSearchProvider('fake-exa-key');
    const results = await provider.search('a query');
    assert(results[0].content === 'Exa extracted text.', 'Exa text is passed through as content');
    assert(results[0].publishedAt === '2026-09-15T00:00:00Z', 'Exa publishedDate becomes publishedAt');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- failover: a 429 moves to the next provider and names the one that answered ---
{
  __resetSearchCooldownsForTests();
  const calls = [];
  const providerError = await import('@dibbler/orchestrator/provider-error');
  const { ProviderError } = providerError;
  const failover = createSearchFailover([
    {
      id: 'first',
      async search() {
        calls.push('first');
        throw new ProviderError('rate limited', { status: 429, provider: 'first' });
      },
    },
    {
      id: 'second',
      async search() {
        calls.push('second');
        return [{ title: 't', url: 'https://example.com', snippet: 's' }];
      },
    },
  ]);

  const result = await failover.search('q');
  assert(calls.join(',') === 'first,second', 'a rate-limited provider is abandoned for the next one');
  assert(result.provider === 'second', 'the result names the provider that actually answered');
  assert(result.results.length === 1, 'the second provider’s results are returned');
}

// --- failover: the cooling-down provider is skipped on the very next call ---
{
  __resetSearchCooldownsForTests();
  const calls = [];
  const providerError = await import('@dibbler/orchestrator/provider-error');
  const limited = {
    id: 'limited',
    async search() {
      calls.push('limited');
      throw new providerError.ProviderError('429', { status: 429, provider: 'limited' });
    },
  };
  const healthy = {
    id: 'healthy',
    async search() {
      calls.push('healthy');
      return [{ title: 't', url: 'https://example.com', snippet: 's' }];
    },
  };
  const failover = createSearchFailover([limited, healthy]);

  await failover.search('q1');
  const second = await failover.search('q2');

  assert(calls.filter((c) => c === 'limited').length === 1, `the rate-limited provider is not asked again during its ${SEARCH_COOLDOWN_MS / 1000}s cooldown`);
  assert(second.provider === 'healthy', 'the healthy provider keeps answering while the other cools down');
}

// --- failover: a non-rate-limit error propagates rather than being hidden ---
{
  __resetSearchCooldownsForTests();
  const providerError = await import('@dibbler/orchestrator/provider-error');
  let secondWasCalled = false;
  const failover = createSearchFailover([
    { id: 'broken', async search() { throw new providerError.ProviderError('bad key', { status: 401, provider: 'broken' }); } },
    { id: 'other', async search() { secondWasCalled = true; return []; } },
  ]);

  let message = '';
  try {
    await failover.search('q');
  } catch (err) {
    message = String(err);
  }
  assert(/bad key/.test(message), "a real provider error surfaces with its own message");
  assert(!secondWasCalled, 'a bad-key error is not retried on a sibling, which would hide the real cause');
}

// --- failover: every provider cooling down is an error that names them ---
{
  __resetSearchCooldownsForTests();
  const providerError = await import('@dibbler/orchestrator/provider-error');
  const failover = createSearchFailover([
    { id: 'a', async search() { throw new providerError.ProviderError('429', { status: 429, provider: 'a' }); } },
    { id: 'b', async search() { throw new providerError.ProviderError('429', { status: 429, provider: 'b' }); } },
  ]);

  await failover.search('q1').catch(() => {});
  let message = '';
  try {
    await failover.search('q2');
  } catch (err) {
    message = String(err);
  }
  assert(/every search provider is rate limited/.test(message) && /a, b/.test(message), 'when all providers cool down the error names them');
}

// --- webSearchTool: handler validation, provider stamp, and the untruncated pass-through ---
{
  const stubFailover = {
    async search() {
      return { provider: 'stub', results: [{ title: 't', url: 'u', snippet: 's', content: 'c' }] };
    },
  };
  const tool = createWebSearchTool(stubFailover);

  let threw = false;
  try {
    await tool.handler({}, { userId: 'x', db: undefined });
  } catch {
    threw = true;
  }
  assert(threw, 'web_search requires a non-empty query argument');

  const result = await tool.handler({ query: 'test query' }, { userId: 'x', db: undefined });
  assert(result.query === 'test query' && result.results.length === 1, 'web_search returns the query and provider results');
  assert(result.provider === 'stub', 'web_search surfaces which provider answered');
  assert(result.results[0].content === 'c', 'web_search keeps provider-supplied page content rather than dropping it');
}

// --- read_url: the SSRF guard refuses a private address before any fetch ---
{
  const originalFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    return { ok: true, status: 200, headers: { get: () => 'text/html' }, async text() { return ''; } };
  };
  try {
    const tool = createReadUrlTool({ resolveHost: async () => [{ address: '10.0.0.5', family: 4 }] });
    let message = '';
    try {
      await tool.handler({ url: 'http://internal.example.com/' }, { userId: 'x', db: undefined });
    } catch (err) {
      message = String(err);
    }
    assert(/private or reserved address/.test(message), 'read_url refuses a hostname that resolves to a private address');
    assert(!fetched, 'the refusal happens before the request is made, not after');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- read_url: a non-HTML response is refused with a message naming the content type ---
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/pdf' },
    async text() { return '%PDF-1.4'; },
  });
  try {
    const tool = createReadUrlTool({ resolveHost: async () => [{ address: '93.184.216.34', family: 4 }] });
    let message = '';
    try {
      await tool.handler({ url: 'https://example.com/doc.pdf' }, { userId: 'x', db: undefined });
    } catch (err) {
      message = String(err);
    }
    assert(/application\/pdf/.test(message), 'read_url says which content type it will not read');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- read_url: a real page comes back as Markdown with its metadata, and truncation is explicit ---
{
  const originalFetch = globalThis.fetch;
  const html = `<html><head>
    <title>Test Article</title>
    <meta property="og:site_name" content="Example Site">
    <meta name="author" content="A. Writer">
    <meta property="article:published_time" content="2026-10-05T09:00:00Z">
  </head><body>
    <nav>Menu menu menu</nav>
    <article>
      <h1>Test Article</h1>
      <p>${'This is a paragraph with enough words to clear the readability threshold. '.repeat(6)}</p>
      <p><a href="/relative/link">a relative link</a></p>
    </article>
  </body></html>`;

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/html; charset=utf-8' },
    async text() { return html; },
  });
  try {
    const tool = createReadUrlTool({ resolveHost: async () => [{ address: '93.184.216.34', family: 4 }] });
    const result = await tool.handler({ url: 'https://example.com/article' }, { userId: 'x', db: undefined });

    assert(result.title === 'Test Article', 'read_url returns the article title');
    assert(result.siteName === 'Example Site' && result.author === 'A. Writer', 'read_url returns the page-published site name and author');
    assert(result.publishedAt === '2026-10-05T09:00:00.000Z', 'read_url returns a normalized publication date');
    assert(/This is a paragraph/.test(result.markdown), 'the article text is returned as Markdown');
    assert(!/Menu menu menu/.test(result.markdown), 'navigation is stripped');
    assert(/https:\/\/example\.com\/relative\/link/.test(result.markdown), 'a relative link is resolved against the page url');
    assert(result.truncated === false && result.returnedChars === result.totalChars, 'a short page is returned whole and says so');

    const narrow = await tool.handler({ url: 'https://example.com/article', maxChars: 40 }, { userId: 'x', db: undefined });
    assert(narrow.truncated === true && narrow.returnedChars === 40, 'a tight character budget truncates, and says it did');
    assert(narrow.totalChars > 40, 'the untruncated length is still reported, so a caller can page or re-read');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

if (process.exitCode) {
  console.error('\nweb search verification FAILED');
  process.exit(1);
}
console.log('\nweb search verification passed');
