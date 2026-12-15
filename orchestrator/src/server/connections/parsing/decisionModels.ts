/**
 * @file orchestrator/src/server/connections/parsing/decisionModels.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the decision-model request bodies
 * @description
 * Structural validation for the POST/PATCH bodies that create and update a decision model, moved
 * verbatim out of connections/parsing.ts when that file outgrew the §10 budget. These answer "is
 * this the right shape", never "is this a valid provider configuration" — the store owns the
 * semantic rules.
 *
 * DECISION_PROVIDERS is the closed list: a decision model either points at OpenRouter's decision
 * tier or at one of this instance's LLM connections, and connectionId must be non-empty when it is
 * supplied. Create requires name and provider; update accepts any subset and lets connectionId be
 * null so a model can be detached from its connection and fall back to the provider default.
 *
 * @api-declaration
 * parseDecisionModelCreate(raw) -> DecisionModelInit | undefined
 * parseDecisionModelUpdate(raw) -> DecisionModelPatch | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { DecisionModelInit, DecisionModelPatch, DecisionModelProviderKind } from '../../../io/decisionModels/types.js';
import { record } from './common.js';

const DECISION_PROVIDERS: ReadonlySet<DecisionModelProviderKind> = new Set(['openrouter-decisions', 'llm-connection']);

export function parseDecisionModelCreate(raw: unknown): DecisionModelInit | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.name !== 'string' || typeof body.provider !== 'string') return undefined;
  if (!DECISION_PROVIDERS.has(body.provider as DecisionModelProviderKind)) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  if (body.connectionId !== undefined && (typeof body.connectionId !== 'string' || body.connectionId === '')) return undefined;
  return {
    name: body.name,
    provider: body.provider as DecisionModelProviderKind,
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(typeof body.connectionId === 'string' ? { connectionId: body.connectionId } : {}),
  };
}

export function parseDecisionModelUpdate(raw: unknown): DecisionModelPatch | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  if (body.provider !== undefined && (typeof body.provider !== 'string' || !DECISION_PROVIDERS.has(body.provider as DecisionModelProviderKind))) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  if (body.connectionId !== undefined && body.connectionId !== null && (typeof body.connectionId !== 'string' || body.connectionId === '')) return undefined;
  return {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.provider === 'string' ? { provider: body.provider as DecisionModelProviderKind } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(body.connectionId !== undefined ? { connectionId: body.connectionId as string | null } : {}),
  };
}
