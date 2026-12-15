/**
 * @file plugins/web/src/exaSearchProvider.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — Exa /search adapter
 * @description
 * The third search provider, and the cheapest one to add: `exa_api_key` is already an install
 * credential because `deep_research` uses Exa's /answer endpoint, so an install that has grounded
 * research configured gets a content-returning search with no new key to paste.
 *
 * Exa returns `text` per result when asked, which fills the same `content` field Tavily fills, so
 * the tool does not care which of them answered. `publishedDate` is passed through when present and
 * left absent when not — Exa does not always know, and an invented date is worse than a null one.
 *
 * No SSRF surface: the query is in the request body to Exa's fixed host.
 *
 * @api-declaration
 * createExaSearchProvider(apiKey) -> SearchProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call to api.exa.ai)
 *     state_ownership: []
 *     external_io:     [Exa /search]
 */

import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import { ProviderError } from '@dibbler/orchestrator/provider-error';
import type { SearchProvider, SearchResult } from './searchProvider.js';

const EXA_SEARCH_URL = 'https://api.exa.ai/search';
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_COUNT = 10;

interface ExaResponse {
  results?: { title?: string; url?: string; text?: string; publishedDate?: string }[];
}

export function createExaSearchProvider(apiKey: string): SearchProvider {
  return {
    id: 'exa',
    async search(query: string, count = 5): Promise<SearchResult[]> {
      const numResults = Math.max(1, Math.min(count, MAX_COUNT));
      const response = await fetchWithRetry(EXA_SEARCH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ query, numResults, contents: { text: { maxCharacters: 4000 } } }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        log.warn(`exa search: request failed with HTTP ${response.status} for query "${query}"`);
        throw new ProviderError(`Exa Search API returned HTTP ${response.status}`, { status: response.status, provider: 'exa' });
      }

      const body = (await response.json()) as ExaResponse;
      const results = body.results ?? [];
      if (results.length === 0) log.info(`exa search: no results for query "${query}"`);

      return results
        .filter((r): r is { title?: string; url: string; text?: string; publishedDate?: string } => Boolean(r.url))
        .map((r) => ({
          title: r.title?.trim() || r.url,
          url: r.url,
          snippet: (r.text ?? '').slice(0, 400),
          ...(r.text ? { content: r.text.slice(0, 4000) } : {}),
          ...(r.publishedDate ? { publishedAt: r.publishedDate } : {}),
        }));
    },
  };
}
