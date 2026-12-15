/**
 * @file plugins/web/src/searchProvider.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — the search family's provider contract
 * @description
 * The one shape every search provider implements, kept separate from any vendor adapter so
 * braveSearchProvider.ts, tavilySearchProvider.ts and exaSearchProvider.ts share a contract without
 * one of them owning it, and so the tool and the failover wrapper never import a vendor module for
 * a type. Same seam shape as researchProvider.ts next door, which does this for the grounding
 * family.
 *
 * `content` and `publishedAt` are optional because they are what separates a good provider from a
 * thin one, not what makes one valid. Brave returns title/url/description and sometimes a page age;
 * Tavily and Exa return an extracted chunk of the page and a publication timestamp. The tool passes
 * whichever the answering provider supplied straight through — a caller that has page content does
 * not need to `read_url` every hit, and a caller that does not still gets a usable result.
 *
 * `provider` is stamped by the wrapper that actually answered, never by the adapter, so a
 * fallen-back search says which provider supplied the answer rather than implying it was the
 * configured first choice.
 *
 * @api-declaration
 * SearchResult — { title, url, snippet, content?, publishedAt? }
 * SearchResults — { provider, results }
 * SearchProvider — { id, search(query, count?) }
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** Extracted page text, when the provider returns it (Tavily, Exa). Truncated by the adapter to
   *  something a chat model can read without flooding a turn. */
  content?: string;
  /** ISO instant of publication, when the provider reports one. Never inferred from the snippet. */
  publishedAt?: string | null;
}

export interface SearchResults {
  /** The provider id that actually answered. */
  provider: string;
  results: SearchResult[];
}

export interface SearchProvider {
  /** Stable id used in a tool result and in the cooldown map, e.g. "brave" or "tavily". */
  id: string;
  search(query: string, count?: number): Promise<SearchResult[]>;
}
