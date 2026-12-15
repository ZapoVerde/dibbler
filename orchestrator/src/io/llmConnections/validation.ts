/**
 * @file orchestrator/src/io/llmConnections/validation.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — connection input validation and canonicalization
 * @description
 * The rules a create/patch must satisfy before any SQL runs: names/models are non-empty, a
 * per-row-key kind supplies exactly one secret source, a shared-credential kind supplies none,
 * openai-compatible requires an endpoint, and OpenRouter-only routing fields cannot leak onto a
 * provider that would ignore or reject them. Keeping these pure makes them directly verifiable
 * without a fake pool.
 *
 * @api-declaration validateInit, validatePatch, canonicalBaseUrl, isPerRowCredentialKind.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { ReasoningHistory } from '../llm/types.js';
import { canonicalBaseUrlFor, isSharedCredentialKind } from './providerPolicy.js';
import type { LlmConnectionInit, LlmConnectionKind, LlmConnectionPatch, SharedCredentialKind } from './types.js';

const REASONING_HISTORY: ReadonlySet<ReasoningHistory> = new Set(['enabled', 'tool-call-turns', 'disabled']);

function reasoningHistory(value: unknown): ReasoningHistory | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && REASONING_HISTORY.has(value as ReasoningHistory)) {
    return value as ReasoningHistory;
  }
  throw new Error('reasoningHistory must be "enabled", "tool-call-turns", or "disabled"');
}

export function isPerRowCredentialKind(kind: LlmConnectionKind): kind is 'anthropic' | 'openai-compatible' {
  return kind === 'anthropic' || kind === 'openai-compatible';
}

export function canonicalBaseUrl(kind: LlmConnectionKind, supplied: string | null | undefined): string | null {
  if (isSharedCredentialKind(kind)) return canonicalBaseUrlFor(kind);
  const value = typeof supplied === 'string' ? supplied.trim() : '';
  if (kind === 'openai-compatible' && !value) {
    throw new Error('kind "openai-compatible" requires a baseUrl');
  }
  return value || null;
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function stringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item.length > 0)) {
    throw new Error(`${field} must be an array of non-empty strings`);
  }
  return value as string[];
}

export interface NormalizedInit {
  name: string;
  kind: LlmConnectionKind;
  model: string;
  apiKey?: string;
  copyApiKeyFrom?: string;
  baseUrl: string | null;
  supportsVision: boolean;
  providerOrder?: string[];
  allowFallbacks: boolean;
  quantizations?: string[];
  reasoningHistory: ReasoningHistory;
}

export function validateInit(init: LlmConnectionInit): NormalizedInit {
  const name = nonEmpty(init.name, 'name');
  const model = nonEmpty(init.model, 'model');
  const kind = init.kind;
  if (isSharedCredentialKind(kind)) {
    if (init.apiKey !== undefined || init.copyApiKeyFrom !== undefined) {
      throw new Error(`kind "${kind}" uses a shared provider credential — apiKey/copyApiKeyFrom are not allowed`);
    }
  } else if ((init.apiKey === undefined) === (init.copyApiKeyFrom === undefined)) {
    throw new Error('exactly one of apiKey/copyApiKeyFrom is required for this connection kind');
  }
  if (init.providerOrder !== undefined || init.quantizations !== undefined) {
    if (kind !== 'openrouter') throw new Error('providerOrder/quantizations are only supported for kind "openrouter"');
  }
  return {
    name,
    kind,
    model,
    ...(init.apiKey !== undefined ? { apiKey: init.apiKey } : {}),
    ...(init.copyApiKeyFrom !== undefined ? { copyApiKeyFrom: init.copyApiKeyFrom } : {}),
    baseUrl: canonicalBaseUrl(kind, init.baseUrl),
    supportsVision: init.supportsVision === true,
    ...(init.providerOrder !== undefined ? { providerOrder: stringArray(init.providerOrder, 'providerOrder') } : {}),
    allowFallbacks: init.allowFallbacks !== false,
    ...(init.quantizations !== undefined ? { quantizations: stringArray(init.quantizations, 'quantizations') } : {}),
    reasoningHistory: reasoningHistory(init.reasoningHistory) ?? 'tool-call-turns',
  };
}

export interface NormalizedPatch {
  name?: string;
  kind?: LlmConnectionKind;
  model?: string;
  apiKey?: string;
  copyApiKeyFrom?: string;
  baseUrl?: string | null;
  supportsVision?: boolean;
  providerOrder?: string[] | null;
  allowFallbacks?: boolean;
  quantizations?: string[] | null;
  reasoningHistory?: ReasoningHistory;
}

export function validatePatch(patch: LlmConnectionPatch, currentKind: LlmConnectionKind): NormalizedPatch {
  const targetKind = patch.kind ?? currentKind;
  if (patch.name !== undefined && (typeof patch.name !== 'string' || patch.name.trim() === '')) {
    throw new Error('name must be a non-empty string');
  }
  if (patch.model !== undefined && (typeof patch.model !== 'string' || patch.model.trim() === '')) {
    throw new Error('model must be a non-empty string');
  }
  if (isSharedCredentialKind(targetKind) && (patch.apiKey !== undefined || patch.copyApiKeyFrom !== undefined)) {
    throw new Error(`kind "${targetKind}" uses a shared provider credential — apiKey/copyApiKeyFrom are not allowed`);
  }
  if (patch.apiKey !== undefined && patch.copyApiKeyFrom !== undefined) {
    throw new Error('provide at most one of apiKey/copyApiKeyFrom');
  }
  if (patch.providerOrder !== undefined || patch.quantizations !== undefined) {
    if (targetKind !== 'openrouter') throw new Error('providerOrder/quantizations are only supported for kind "openrouter"');
  }
  return {
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
    ...(patch.model !== undefined ? { model: patch.model.trim() } : {}),
    ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
    ...(patch.copyApiKeyFrom !== undefined ? { copyApiKeyFrom: patch.copyApiKeyFrom } : {}),
    ...(patch.baseUrl !== undefined ? { baseUrl: canonicalBaseUrl(targetKind, patch.baseUrl) } : {}),
    ...(patch.supportsVision !== undefined ? { supportsVision: patch.supportsVision } : {}),
    ...(patch.providerOrder !== undefined
      ? { providerOrder: patch.providerOrder === null ? null : stringArray(patch.providerOrder, 'providerOrder') ?? null }
      : {}),
    ...(patch.allowFallbacks !== undefined ? { allowFallbacks: patch.allowFallbacks } : {}),
    ...(patch.quantizations !== undefined
      ? { quantizations: patch.quantizations === null ? null : stringArray(patch.quantizations, 'quantizations') ?? null }
      : {}),
    ...(patch.reasoningHistory !== undefined ? { reasoningHistory: reasoningHistory(patch.reasoningHistory) } : {}),
  };
}

/** A kind switch is the one patch that can strand a credential: moving to a per-row kind needs a
 *  key of its own, moving to a shared kind drops the old ciphertext. */
export function assertKindSwitchHasCredential(
  targetKind: LlmConnectionKind,
  currentKind: LlmConnectionKind,
  patch: NormalizedPatch,
): void {
  if (targetKind === currentKind) return;
  if (isSharedCredentialKind(targetKind)) return;
  if (isPerRowCredentialKind(targetKind) && isSharedCredentialKind(currentKind)) {
    if (patch.apiKey === undefined && patch.copyApiKeyFrom === undefined) {
      throw new Error(`kind "${targetKind}" needs its own key — provide apiKey or copyApiKeyFrom when leaving a shared-credential kind`);
    }
  }
}

export function sharedCredentialKindOf(kind: LlmConnectionKind): SharedCredentialKind | null {
  return isSharedCredentialKind(kind) ? kind : null;
}
