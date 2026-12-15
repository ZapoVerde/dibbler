/**
 * @file plugins/web/src/braveSearchProvider.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — Brave Search API access
 * @description
 * A thin adapter behind `searchProvider.ts`'s contract, deliberately not baked into webSearchTool.ts
 * directly: swapping or adding a provider means writing a new adapter, not touching the tool
 * definition or orchestrator wiring — same seam shape as io/llm/types.ts's LlmProvider
 * (principles.md §6).
 *
 * Returns title/url/description, plus Brave's own page age when it reports one. It does **not**
 * return page content — Brave's web endpoint does not supply article text, and the tool's
 * description says so, because a model told "here is a result" will otherwise assume the snippet is
 * the page and answer from a sentence. The providers that do extract content (Tavily, Exa) fill the
 * same optional field, so a caller never has to know which one answered to know what it got.
 *
 * Only ever calls Brave's own API host, never a URL the LLM supplies, so this adapter carries no
 * SSRF surface itself. Reading an arbitrary page is `read_url`, which goes through the guard in
 * orchestrator/src/io/fetchUntrusted.ts.
 *
 * @api-declaration
 * createBraveSearchProvider(apiKey) -> SearchProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [Brave Search API]
 */

import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import { ProviderError } from '@dibbler/orchestrator/provider-error';
import type { SearchProvider, SearchResult } from './searchProvider.js';

const BRAVE_SEARCH_URL = 'https://api.search.brave.com/res/v1/web/search';
const MAX_COUNT = 10;

interface BraveResponse {
  web?: {
    results?: { title?: string; url?: string; description?: string; page_age?: string }[];
  };
}

export function createBraveSearchProvider(apiKey: string): SearchProvider {
  return {
    id: 'brave',
    async search(query: string, count = 5): Promise<SearchResult[]> {
      const boundedCount = Math.max(1, Math.min(count, MAX_COUNT));
      const url = `${BRAVE_SEARCH_URL}?q=${encodeURIComponent(query)}&count=${boundedCount}`;

      const response = await fetchWithRetry(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
      });

      if (!response.ok) {
        log.warn(`brave search: request failed with HTTP ${response.status} for query "${query}"`);
        throw new ProviderError(`Brave Search API returned HTTP ${response.status}`, {
          status: response.status,
          provider: 'brave',
        });
      }

      const body = (await response.json()) as BraveResponse;
      const results = body.web?.results ?? [];
      if (results.length === 0) {
        log.info(`brave search: no results for query "${query}"`);
      }

      return results
        .filter((r): r is { title: string; url: string; description?: string; page_age?: string } => Boolean(r.title && r.url))
        .map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description ?? '',
          ...(r.page_age ? { publishedAt: r.page_age } : {}),
        }));
    },
  };
}
