/**
 * @file orchestrator/src/io/decisionModels/openRouterDecisions.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — OpenRouter native Decisions API adapter
 * @description
 * Ported from BigImagine. Translates the stable Decision Model contract to OpenRouter's non-chat
 * Decisions endpoint (POST https://openrouter.ai/api/alpha/decisions) and maps its typed answers
 * back without exposing wire types to callers. Unlike chat transports this endpoint generates no
 * text: it reads `state` and returns a typed answer per named question (noul/choice/score). It
 * authenticates with the shared openrouter_api_key credential.
 *
 * @api-declaration
 * OPENROUTER_DECISIONS_URL, OPENROUTER_DECISIONS_MODEL, createOpenRouterDecisionsDecisionProvider
 *
 * @contract
 *   assertions:
 *     purity:          impure (network IO; fetchImpl injectable for tests)
 *     state_ownership: []
 *     external_io:     [OpenRouter Decisions API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import type { DecisionAnswer, DecisionModelProvider, DecisionRequest, DecisionResult } from './types.js';

export const OPENROUTER_DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';
export const OPENROUTER_DECISIONS_MODEL = 'openai/gpt-6-luna-decisions';

export interface OpenRouterDecisionsConfig {
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createOpenRouterDecisionsDecisionProvider(config: OpenRouterDecisionsConfig): DecisionModelProvider {
  const doFetch = config.fetchImpl ?? fetchWithRetry;
  return {
    async decide(request: DecisionRequest, options?: { signal?: AbortSignal }): Promise<DecisionResult> {
      const response = await doFetch(OPENROUTER_DECISIONS_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, state: request.state, questions: request.questions }),
        signal: options?.signal,
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`OpenRouter Decisions failed (HTTP ${response.status})${body ? `: ${body.slice(0, 500)}` : ''}`);
      }
      const payload: unknown = await response.json();
      if (!isRecord(payload) || !isRecord(payload.answers)) {
        throw new Error('OpenRouter Decisions response is missing an answers object');
      }
      const usage =
        isRecord(payload.usage) &&
        typeof payload.usage.input_tokens === 'number' &&
        typeof payload.usage.output_tokens === 'number'
          ? { input_tokens: payload.usage.input_tokens, output_tokens: payload.usage.output_tokens }
          : undefined;
      return {
        model: typeof payload.model === 'string' && payload.model ? payload.model : config.model,
        answers: payload.answers as Record<string, DecisionAnswer>,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
