/**
 * @file orchestrator/src/server/connections/parsing/text.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the LLM (text) connection request bodies
 * @description
 * Structural validation for the POST/PATCH bodies that create, update, or draft an LLM connection,
 * moved verbatim out of connections/parsing.ts when that file outgrew the §10 budget. These answer
 * "is this the right shape", never "is this a valid provider configuration" — the store owns the
 * semantic rules so the same rule applies to an import, a seed, and the HTTP surface.
 *
 * LLM_KINDS is the closed list of connection kinds the admin surface accepts. Create requires name,
 * model, and a known kind; update accepts any subset, and lets baseUrl be null (cleared) while the
 * list fields providerOrder/quantizations accept null to mean "back to the default order". The
 * catalog parser is the draft-only shape: no name/model yet, so an operator can browse models
 * before committing to one.
 *
 * @api-declaration
 * parseConnectionCreate(raw) -> LlmConnectionInit | undefined
 * parseConnectionUpdate(raw) -> LlmConnectionPatch | undefined
 * parseConnectionCatalog(raw) -> ConnectionCatalogDraft | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ReasoningHistory } from '../../../io/llm/types.js';
import type { LlmConnectionInit, LlmConnectionKind, LlmConnectionPatch } from '../../../io/llmConnections/types.js';
import type { ConnectionCatalogDraft } from '../catalog.js';
import { record, strings } from './common.js';

const REASONING_HISTORY: ReadonlySet<ReasoningHistory> = new Set(['enabled', 'tool-call-turns', 'disabled']);

function reasoningHistory(value: unknown): ReasoningHistory | undefined {
  return typeof value === 'string' && REASONING_HISTORY.has(value as ReasoningHistory)
    ? (value as ReasoningHistory)
    : undefined;
}

const LLM_KINDS: ReadonlySet<LlmConnectionKind> = new Set([
  'anthropic',
  'openai-compatible',
  'openrouter',
  'deepseek',
  'opendesign',
  'opencode-go',
  'gemini',
]);

export function parseConnectionCreate(raw: unknown): LlmConnectionInit | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.name !== 'string' || typeof body.model !== 'string') return undefined;
  if (typeof body.kind !== 'string' || !LLM_KINDS.has(body.kind as LlmConnectionKind)) return undefined;
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') return undefined;
  if (body.copyApiKeyFrom !== undefined && typeof body.copyApiKeyFrom !== 'string') return undefined;
  if (body.baseUrl !== undefined && body.baseUrl !== null && typeof body.baseUrl !== 'string') return undefined;
  if (body.supportsVision !== undefined && typeof body.supportsVision !== 'boolean') return undefined;
  if (body.allowFallbacks !== undefined && typeof body.allowFallbacks !== 'boolean') return undefined;
  if (body.reasoningHistory !== undefined && reasoningHistory(body.reasoningHistory) === undefined) return undefined;
  const providerOrder = body.providerOrder === undefined ? undefined : strings(body.providerOrder);
  const quantizations = body.quantizations === undefined ? undefined : strings(body.quantizations);
  if (body.providerOrder !== undefined && !providerOrder) return undefined;
  if (body.quantizations !== undefined && !quantizations) return undefined;
  return {
    name: body.name,
    kind: body.kind as LlmConnectionKind,
    model: body.model,
    ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    ...(typeof body.copyApiKeyFrom === 'string' ? { copyApiKeyFrom: body.copyApiKeyFrom } : {}),
    ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
    ...(typeof body.supportsVision === 'boolean' ? { supportsVision: body.supportsVision } : {}),
    ...(providerOrder ? { providerOrder } : {}),
    ...(typeof body.allowFallbacks === 'boolean' ? { allowFallbacks: body.allowFallbacks } : {}),
    ...(quantizations ? { quantizations } : {}),
    ...(reasoningHistory(body.reasoningHistory) ? { reasoningHistory: reasoningHistory(body.reasoningHistory) } : {}),
  };
}

export function parseConnectionUpdate(raw: unknown): LlmConnectionPatch | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  if (body.kind !== undefined && (typeof body.kind !== 'string' || !LLM_KINDS.has(body.kind as LlmConnectionKind))) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') return undefined;
  if (body.copyApiKeyFrom !== undefined && typeof body.copyApiKeyFrom !== 'string') return undefined;
  if (body.baseUrl !== undefined && body.baseUrl !== null && typeof body.baseUrl !== 'string') return undefined;
  if (body.supportsVision !== undefined && typeof body.supportsVision !== 'boolean') return undefined;
  if (body.allowFallbacks !== undefined && typeof body.allowFallbacks !== 'boolean') return undefined;
  if (body.reasoningHistory !== undefined && reasoningHistory(body.reasoningHistory) === undefined) return undefined;
  const providerOrder = body.providerOrder === null ? null : body.providerOrder === undefined ? undefined : strings(body.providerOrder);
  const quantizations = body.quantizations === null ? null : body.quantizations === undefined ? undefined : strings(body.quantizations);
  if (body.providerOrder !== undefined && body.providerOrder !== null && !providerOrder) return undefined;
  if (body.quantizations !== undefined && body.quantizations !== null && !quantizations) return undefined;
  return {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.kind === 'string' ? { kind: body.kind as LlmConnectionKind } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    ...(typeof body.copyApiKeyFrom === 'string' ? { copyApiKeyFrom: body.copyApiKeyFrom } : {}),
    ...(body.baseUrl !== undefined ? { baseUrl: body.baseUrl as string | null } : {}),
    ...(typeof body.supportsVision === 'boolean' ? { supportsVision: body.supportsVision } : {}),
    ...(providerOrder !== undefined ? { providerOrder } : {}),
    ...(typeof body.allowFallbacks === 'boolean' ? { allowFallbacks: body.allowFallbacks } : {}),
    ...(quantizations !== undefined ? { quantizations } : {}),
    ...(reasoningHistory(body.reasoningHistory) ? { reasoningHistory: reasoningHistory(body.reasoningHistory) } : {}),
  };
}

/** POST /v1/admin/connections/catalog — the draft-only shape. No name/model yet: this is the
 *  step that exists so an operator does not have to guess a model id before they can browse. */
export function parseConnectionCatalog(raw: unknown): ConnectionCatalogDraft | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.kind !== 'string' || !LLM_KINDS.has(body.kind as LlmConnectionKind)) return undefined;
  if (body.baseUrl !== undefined && body.baseUrl !== null && typeof body.baseUrl !== 'string') return undefined;
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') return undefined;
  return {
    kind: body.kind as LlmConnectionKind,
    ...(typeof body.baseUrl === 'string' && body.baseUrl.trim() ? { baseUrl: body.baseUrl } : {}),
    ...(typeof body.apiKey === 'string' && body.apiKey ? { apiKey: body.apiKey } : {}),
  };
}
