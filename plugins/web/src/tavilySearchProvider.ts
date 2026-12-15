/**
 * @file plugins/web/src/tavilySearchProvider.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — Tavily search API access
 * @description
 * The second search provider, and the reason `content` exists on a search result at all. Tavily
 * returns an extracted chunk of each page alongside its title and URL, which turns "search then
 * read five pages" into one call for the common case — a question answered by what a page says,
 * not by whether its title looks right.
 *
 * That is a deliberate difference from Brave, not a replacement: Brave is cheap and fast and its
 * snippet is enough to pick a URL, while Tavily costs more per search and is worth it exactly when
 * the model is about to read the pages anyway. Both sit behind the same contract, and the failover
 * wrapper decides which one answers.
 *
 * `published_date` is passed through untouched when Tavily reports one, because "is this still
 * true?" is a question a chat model asks constantly and guessing it from a snippet is how a stale
 * answer gets presented as current.
 *
 * No SSRF surface: the query travels in the request body to Tavily's fixed host, and Tavily does
 * its own fetching.
 *
 * @api-declaration
 * DEFAULT_MAX_RESULTS — 8, Tavily's own recommended ceiling
 * createTavilySearchProvider(apiKey) -> SearchProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call to api.tavily.com)
 *     state_ownership: []
 *     external_io:     [Tavily Search API]
 */

import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import { ProviderError } from '@dibbler/orchestrator/provider-error';
import type { SearchProvider, SearchResult } from './searchProvider.js';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const REQUEST_TIMEOUT_MS = 25_000;

export const DEFAULT_MAX_RESULTS = 8;

interface TavilyResponse {
  results?: { title?: string; url?: string; content?: string; published_date?: string }[];
}

export function createTavilySearchProvider(apiKey: string): SearchProvider {
  return {
    id: 'tavily',
    async search(query: string, count = 5): Promise<SearchResult[]> {
      const maxResults = Math.max(1, Math.min(count, DEFAULT_MAX_RESULTS));
      const response = await fetchWithRetry(TAVILY_SEARCH_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query,
          search_depth: 'basic',
          chunks_per_source: 3,
          max_results: maxResults,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        log.warn(`tavily search: request failed with HTTP ${response.status} for query "${query}"`);
        throw new ProviderError(`Tavily Search API returned HTTP ${response.status}`, {
          status: response.status,
          provider: 'tavily',
        });
      }

      const body = (await response.json()) as TavilyResponse;
      const results = body.results ?? [];
      if (results.length === 0) log.info(`tavily search: no results for query "${query}"`);

      return results
        .filter((r): r is { title?: string; url: string; content?: string; published_date?: string } => Boolean(r.url))
        .map((r) => ({
          // Tavily occasionally omits a title; the URL is a better label than an empty string.
          title: r.title?.trim() || r.url,
          url: r.url,
          snippet: (r.content ?? '').slice(0, 400),
          ...(r.content ? { content: r.content.slice(0, 4000) } : {}),
          ...(r.published_date ? { publishedAt: r.published_date } : {}),
        }));
    },
  };
}
