/**
 * @file plugins/web/src/deepResearchTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the deep_research RegisteredTool
 * @description
 * The escalation sibling of web_search: one grounded research call instead of a search result set
 * the model has to fetch and read itself. It exists because some questions ("which robot vacuum is
 * actually good for pet hair, and what do owners complain about") need several sources weighed,
 * and ten ingest_url round trips is both slower and flatter than one grounded synthesis.
 *
 * The provider is resolved per call, not held from boot: the active Grounding connection in
 * Settings → Connections is the source of truth, so switching its model (or activating another
 * row) takes effect on the next research turn with no restart. A resolver that throws an
 * actionable error when nothing is active beats a tool that is absent until the next deploy.
 *
 * It returns the synthesis *and* the sources it cited, because the answer alone is a second
 * reasoning engine's output (principles.md §2). The calling model keeps the source URLs when it
 * reuses the answer, so a claim can still be traced and re-fetched. The description also says not
 * to present a price from this tool as current: grounded search reads whatever the cited pages say,
 * and a retailer price is only true when a price source says so at a known time.
 *
 * @api-declaration
 * createDeepResearchTool(resolveProvider) — returns the deep_research RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (delegates to the resolved ResearchProvider's network call)
 *     state_ownership: []
 *     external_io:     [grounding connection store via the resolver; the provider's API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { ResearchProvider } from './researchProvider.js';

/** Resolves the active grounding connection into a provider for this call. Throws when no row is
 *  active or its shared credential is unconfigured, with a message naming the next step. */
export type ResearchProviderResolver = () => Promise<ResearchProvider>;

interface DeepResearchArgs {
  query: string;
}

function isDeepResearchArgs(value: unknown): value is DeepResearchArgs {
  if (typeof value !== 'object' || value === null) return false;
  const query = (value as Record<string, unknown>).query;
  return typeof query === 'string' && query.trim() !== '';
}

export function createDeepResearchTool(resolveProvider: ResearchProviderResolver): RegisteredTool {
  return {
    definition: {
      name: 'deep_research',
      description:
        'Research an open-ended question across several web sources and return a cited synthesis. ' +
        'Use this when the answer needs judgement across sources (comparisons, "what is actually good ' +
        'for X", current recommendations) rather than a single lookup. Prefer web_search for a quick ' +
        'fact or a known site, and ingest_url to keep a specific page. The result includes the answer, ' +
        'the source urls it cited, and the search queries it ran — keep the source urls in your reply. ' +
        'Never report a price from this tool as current: it reads whatever the cited pages said, so a ' +
        'live price still has to come from a price source checked at a known time.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'The research question, phrased as a person would ask it. Include constraints that ' +
              'matter (budget, region, use case) — they improve the searches the model chooses.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isDeepResearchArgs(args)) {
        throw new Error('deep_research requires a non-empty query: string argument');
      }
      const provider = await resolveProvider();
      return provider.research(args.query.trim());
    },
  };
}
