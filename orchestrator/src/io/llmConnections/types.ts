/**
 * @file orchestrator/src/io/llmConnections/types.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — named LLM connection contracts
 * @description
 * The registry's public shapes: the supported provider kinds, the redacted row an admin surface
 * may read back, the create/patch inputs, and the store boundary. No credentials ever appear in a
 * row; `usesProviderCredential` and `providerCredentialConfigured` are the only credential signals.
 *
 * @api-declaration
 * LlmConnectionKind, LlmConnectionRow, LlmConnectionInit, LlmConnectionPatch, LlmConnectionProfile,
 * LlmConnectionStore, LlmConnectionDbRow.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmProfile } from '../llm/profiles.js';
import type { ReasoningHistory } from '../llm/types.js';

/** Kinds that authenticate through the workspace's shared, encrypted provider credential rather
 *  than a per-row key. A row of one of these kinds stores provider + model only. */
export type SharedCredentialKind = 'openrouter' | 'deepseek' | 'opendesign' | 'opencode-go' | 'gemini';

export type LlmConnectionKind = 'anthropic' | 'openai-compatible' | SharedCredentialKind;

export interface LlmConnectionRow {
  id: string;
  name: string;
  kind: LlmConnectionKind;
  model: string;
  baseUrl: string | null;
  supportsVision: boolean;
  usesProviderCredential: boolean;
  providerCredentialConfigured: boolean;
  providerOrder: string[] | null;
  allowFallbacks: boolean;
  quantizations: string[] | null;
  /** How much stored assistant reasoning this connection carries into later turns. */
  reasoningHistory: ReasoningHistory;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LlmConnectionInit {
  name: string;
  kind: LlmConnectionKind;
  model: string;
  /** Required for anthropic/openai-compatible; rejected for every shared-credential kind. */
  apiKey?: string;
  /** Alternative to apiKey for a per-row-key kind: copy the ciphertext of an existing row. */
  copyApiKeyFrom?: string;
  /** Required for openai-compatible; optional for anthropic; canonicalized for provider kinds. */
  baseUrl?: string;
  supportsVision?: boolean;
  /** OpenRouter-only upstream pinning. */
  providerOrder?: string[];
  allowFallbacks?: boolean;
  /** OpenRouter-only quantization filter. */
  quantizations?: string[];
  /** Default 'tool-call-turns'. */
  reasoningHistory?: ReasoningHistory;
}

export interface LlmConnectionPatch {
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

/** A stored connection resolved into the runtime profile shape, plus the stable identity a caller
 *  needs for diagnostics and per-family selectors. */
export interface LlmConnectionProfile extends LlmProfile {
  connectionId: string;
  connectionName: string;
}

export type LlmConnectionRemoveResult = 'ok' | 'not_found' | 'is_active';

export interface LlmConnectionStore {
  list(): Promise<LlmConnectionRow[]>;
  create(init: LlmConnectionInit): Promise<LlmConnectionRow>;
  update(id: string, patch: LlmConnectionPatch): Promise<LlmConnectionRow | undefined>;
  remove(id: string): Promise<LlmConnectionRemoveResult>;
  activate(id: string): Promise<boolean>;
  resolveById(id: string): Promise<LlmConnectionProfile | undefined>;
  resolveByName(name: string): Promise<LlmConnectionProfile | undefined>;
  resolveActive(): Promise<LlmConnectionProfile | undefined>;
}

/** Internal DB row shared only by the registry's store and mapping modules. */
export interface LlmConnectionDbRow {
  id: string;
  name: string;
  kind: LlmConnectionKind;
  model: string;
  api_key_ciphertext: string | null;
  base_url: string | null;
  supports_vision: boolean;
  provider_order: string[] | null;
  allow_fallbacks: boolean;
  quantizations: string[] | null;
  reasoning_history: ReasoningHistory;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}
