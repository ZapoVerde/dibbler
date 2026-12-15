/**
 * @file plugins/web/src/exaGroundingProvider.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — Exa /answer adapter for the grounding family
 * @description
 * The second grounding kind beside Gemini. Exa's /answer runs its own search and returns a
 * synthesized answer plus the citations it used, which is the same shape deep_research already
 * consumes — so switching research provider is a row in Settings → Connections → Grounding, not a
 * tool change.
 *
 * `model` is Exa's own answer model (exa, exa-pro, exa-research, exa-fast), stored in the
 * connection's model column. That is deliberately the same "model is a column" rule Gemini
 * follows: choosing a deeper or cheaper answer is a tab edit, not a deploy.
 *
 * Exa does not expose the search queries it ran, so `searchQueries` is always empty here. That is
 * honest rather than invented — the answer and citations are what the caller can verify.
 *
 * No SSRF surface: the LLM-supplied query travels in the request body to Exa's fixed host; Exa
 * performs the web fetches on its own side, like the Gemini adapter.
 *
 * @api-declaration
 * DEFAULT_EXA_MODEL — 'exa'
 * createExaGroundingProvider(apiKey, model?) -> ResearchProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call to api.exa.ai)
 *     state_ownership: []
 *     external_io:     [Exa /answer]
 */

import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import { ProviderError } from '@dibbler/orchestrator/provider-error';
import type { ResearchProvider, ResearchResult, ResearchSource } from './researchProvider.js';

const EXA_ANSWER_URL = 'https://api.exa.ai/answer';
const REQUEST_TIMEOUT_MS = 60_000;

export const DEFAULT_EXA_MODEL = 'exa';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function dedupeSources(sources: ResearchSource[]): ResearchSource[] {
  const seen = new Set<string>();
  const out: ResearchSource[] = [];
  for (const source of sources) {
    if (seen.has(source.url)) continue;
    seen.add(source.url);
    out.push(source);
  }
  return out;
}

export function createExaGroundingProvider(
  apiKey: string,
  model: string = DEFAULT_EXA_MODEL,
): ResearchProvider {
  return {
    async research(query: string): Promise<ResearchResult> {
      const response = await fetchWithRetry(EXA_ANSWER_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({ query, model }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const suffix = detail ? `: ${detail.slice(0, 300)}` : '';
        log.warn(`exa answer: HTTP ${response.status} for query "${query}"${suffix}`);
        throw new ProviderError(`Exa answer returned HTTP ${response.status}${suffix}`, {
          status: response.status,
          provider: 'exa',
          detail,
        });
      }

      const body: unknown = await response.json();
      const answer = isRecord(body) && typeof body.answer === 'string' ? body.answer.trim() : '';
      if (!answer) {
        throw new Error('Exa answer returned no answer text');
      }

      const sources: ResearchSource[] = [];
      if (isRecord(body) && Array.isArray(body.citations)) {
        for (const citation of body.citations) {
          if (!isRecord(citation) || typeof citation.url !== 'string' || citation.url === '') continue;
          sources.push({
            title: typeof citation.title === 'string' && citation.title !== '' ? citation.title : citation.url,
            url: citation.url,
          });
        }
      }

      return {
        query,
        answer,
        sources: dedupeSources(sources),
        searchQueries: [],
      };
    },
  };
}
