/**
 * @file plugins/web/src/researchProvider.ts
 * @stamp 2026-11-08
 * @architectural-role Pure Function — the grounding family's provider contract
 * @description
 * The one shape every grounding kind implements: one question in, one cited synthesis out. Kept
 * separate from any vendor adapter so geminiGroundingProvider.ts and exaGroundingProvider.ts share
 * a contract without either owning it, and so the tool never imports a vendor module for a type.
 *
 * @api-declaration ResearchSource — { title, url }
 * ResearchResult — { query, answer, sources, searchQueries }
 * ResearchProvider — .research(query) -> ResearchResult
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface ResearchSource {
  title: string;
  url: string;
}

export interface ResearchResult {
  query: string;
  answer: string;
  sources: ResearchSource[];
  searchQueries: string[];
  /** The Grounding row that actually answered. Set by the plugin's fallback wrapper, not by a
   *  provider adapter, so a fallen-back research call says which provider supplied the answer. */
  provider?: string;
}

export interface ResearchProvider {
  research(query: string): Promise<ResearchResult>;
}
