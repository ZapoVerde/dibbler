/**
 * @file plugins/web/src/geminiGroundingProvider.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — Grounding with Google Search via the Gemini Interactions API
 * @description
 * The escalation path beside braveSearchProvider.ts: instead of returning ten title/url/snippet
 * rows for Dibbler's own LLM to read, this asks Gemini to run Google Search itself and come back with a
 * synthesized answer plus the exact `url_citation` annotations it used. That is the API shape of
 * the consumer "AI Mode" experience the deployment already trusts for open-ended research, without
 * scraping a consumer surface or automating a logged-in Google account.
 *
 * Two deliberate choices:
 *
 * - **Flash, not the frontier model.** Grounding is a separate SKU from the model: it is billed
 *   per *search query* (5,000 free/month shared across Gemini 3+ models, then $14/1,000), not per
 *   token. Argon's frontier token price buys reasoning this tool does not need — Dibbler's own chat
 *   model still reasons over the result (principles.md §2). The default here is Flash for that
 *   reason; `model` is injectable only so a deployment can move it without editing this file.
 * - **No SSRF surface.** `query` is LLM-supplied but travels in the request body to Google's fixed
 *   API host, never as a URL Dibbler fetches. Google performs the web fetches on its own side, so this
 *   never needs fetchUntrusted.ts — the same reason braveSearchProvider.ts does not use it.
 *
 * The response parser is tolerant on purpose. The Interactions API returns `steps` with
 * `model_output` content blocks and `url_citation` annotations, while older deployments/models may
 * answer with `candidates[0].content.parts` + `groundingMetadata`. Both are understood, and a
 * missing field degrades to "no sources" rather than throwing — but a response with no answer text
 * at all does throw, because an empty research answer silently presented as truth is worse than a
 * visible failure (principles.md §11).
 *
 * @api-declaration
 * DEFAULT_RESEARCH_MODEL — the grounding-capable Flash model this tool defaults to
 * ResearchSource — { title, url }
 * ResearchResult — { query, answer, sources, searchQueries }
 * ResearchProvider — .research(query) -> ResearchResult
 * createGeminiGroundingProvider(apiKey, model?) -> ResearchProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call to the Gemini API)
 *     state_ownership: []
 *     external_io:     [Gemini Interactions API with the google_search tool]
 */

import { fetchWithRetry } from '@dibbler/orchestrator/http-retry';
import { log } from '@dibbler/orchestrator/logger';
import { ProviderError } from '@dibbler/orchestrator/provider-error';
import type { ResearchProvider, ResearchResult, ResearchSource } from './researchProvider.js';

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// Pinned to the revision the grounding response shape was documented against. Bump alongside the
// parser when the Interactions API changes, rather than silently accepting a moved schema.
const API_REVISION = '2026-05-20';
const REQUEST_TIMEOUT_MS = 60_000;

export const DEFAULT_RESEARCH_MODEL = 'gemini-3.8-flash';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textBlocks(content: unknown): { text: string; sources: ResearchSource[] } {
  if (!Array.isArray(content)) return { text: '', sources: [] };
  const parts: string[] = [];
  const sources: ResearchSource[] = [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
    parts.push(block.text);
    if (!Array.isArray(block.annotations)) continue;
    for (const annotation of block.annotations) {
      if (!isRecord(annotation) || annotation.type !== 'url_citation') continue;
      if (typeof annotation.url !== 'string' || annotation.url === '') continue;
      sources.push({
        title: typeof annotation.title === 'string' && annotation.title !== '' ? annotation.title : annotation.url,
        url: annotation.url,
      });
    }
  }
  return { text: parts.join('\n'), sources };
}

/** The current Interactions shape: `{ steps: [{ type, content | arguments }] }`. */
function parseInteractionSteps(body: unknown): Omit<ResearchResult, 'query'> {
  const steps = isRecord(body) && Array.isArray(body.steps) ? body.steps : [];
  const answers: string[] = [];
  const sources: ResearchSource[] = [];
  const searchQueries: string[] = [];

  for (const step of steps) {
    if (!isRecord(step)) continue;
    if (step.type === 'model_output') {
      const parsed = textBlocks(step.content);
      if (parsed.text) answers.push(parsed.text);
      sources.push(...parsed.sources);
      continue;
    }
    if (step.type === 'google_search_call' && isRecord(step.arguments) && Array.isArray(step.arguments.queries)) {
      for (const query of step.arguments.queries) {
        if (typeof query === 'string' && query !== '') searchQueries.push(query);
      }
    }
  }

  return { answer: answers.join('\n\n'), sources: dedupeSources(sources), searchQueries };
}

/** The pre-Interactions shape: `{ candidates: [{ content: { parts }, groundingMetadata }] }`. */
function parseCandidates(body: unknown): Omit<ResearchResult, 'query'> {
  const candidate = isRecord(body) && Array.isArray(body.candidates) ? body.candidates[0] : undefined;
  if (!isRecord(candidate)) return { answer: '', sources: [], searchQueries: [] };

  const content = isRecord(candidate.content) ? candidate.content.parts : undefined;
  const answer = Array.isArray(content)
    ? content
        .filter((part): part is { text: string } => isRecord(part) && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
    : '';

  const metadata = isRecord(candidate.groundingMetadata) ? candidate.groundingMetadata : {};
  const chunks = Array.isArray(metadata.groundingChunks) ? metadata.groundingChunks : [];
  const sources: ResearchSource[] = [];
  for (const chunk of chunks) {
    if (!isRecord(chunk) || !isRecord(chunk.web)) continue;
    const uri = chunk.web.uri;
    if (typeof uri !== 'string' || uri === '') continue;
    sources.push({
      title: typeof chunk.web.title === 'string' && chunk.web.title !== '' ? chunk.web.title : uri,
      url: uri,
    });
  }

  const searchQueries = Array.isArray(metadata.webSearchQueries)
    ? metadata.webSearchQueries.filter((query): query is string => typeof query === 'string' && query !== '')
    : [];

  return { answer, sources: dedupeSources(sources), searchQueries };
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

export function createGeminiGroundingProvider(
  apiKey: string,
  model: string = DEFAULT_RESEARCH_MODEL,
): ResearchProvider {
  return {
    async research(query: string): Promise<ResearchResult> {
      const response = await fetchWithRetry(INTERACTIONS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
          'Api-Revision': API_REVISION,
        },
        body: JSON.stringify({
          model,
          input: query,
          tools: [{ type: 'google_search' }],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const suffix = detail ? `: ${detail.slice(0, 300)}` : '';
        log.warn(`gemini grounding: HTTP ${response.status} for query "${query}"${suffix}`);
        throw new ProviderError(`Gemini grounding returned HTTP ${response.status}${suffix}`, {
          status: response.status,
          provider: 'gemini-grounding',
          detail: detail,
        });
      }

      const body: unknown = await response.json();
      const steps = parseInteractionSteps(body);
      const parsed = steps.answer ? steps : parseCandidates(body);

      if (!parsed.answer) {
        throw new Error('Gemini grounding returned no answer text');
      }

      return { query, ...parsed };
    },
  };
}
