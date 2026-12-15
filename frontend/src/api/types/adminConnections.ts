/**
 * @file frontend/src/api/types/adminConnections.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written admin connection-registry shapes for LLM, image, grounding and decision models
 * @description
 * The wire shapes for the admin connection registries: stored credentials, the active profile
 * setting, LLM connections and their create/update/catalog/test inputs, image and grounding
 * connections, decision models and the model catalogue. The `*Kind` unions are the closed
 * vocabularies each registry accepts; the summaries never carry a secret, only whether one is
 * configured. `ActiveProfileSetting` embeds the LLM connection list so the picker can render in
 * one response.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * CredentialSummary — one provider credential's name/configured state
 * ActiveProfileSetting — the active profile/model, fallbacks and the LLM connection list
 * LlmConnectionKind, LlmConnectionSummary, CreateConnectionInput, UpdateConnectionInput,
 *   ConnectionCatalogInput, ConnectionTestResult — the LLM registry and its form payloads
 * ImageConnectionKind, ImageConnectionPurpose, ImageConnectionSummary — the image registry
 * GroundingConnectionKind, GroundingConnectionSummary — the deep-research grounding registry
 * VisionConnectionKind, VisionConnectionSummary — the named vision-reader registry
 * DecisionModelProviderKind, DecisionModelSummary, ProfileModelsResult — decision models and
 *   a profile's live model catalogue
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// orchestrator/src/io/providerCredentials.ts CredentialSummary
export interface CredentialSummary {
  /** Any registered name, including a package's own. The list is registry-driven, not a core
   *  constant, so a third-party package's credential appears here without a core edit. */
  name: string;
  configured: boolean;
  updatedAt: string | null;
  /** Non-secret description of what the value points at (a mailbox address, a login), when known. */
  label: string | null;
  /** Every package that declares or reads this name, plus `core` when the platform itself reads it.
   *  The column that answers "who needs this?", and the same table a purge consults. */
  usedBy: string[];
}

// orchestrator/src/server/adminServer.ts ActiveProfileSetting
export interface ActiveProfileSetting {
  activeProfile: string;
  activeModel: string;
  fallbackConnectionId: string | null;
  fallbackGroundingConnectionId: string | null;
  profileNames: string[];
  visionCapableProfiles: string[];
  connections: LlmConnectionSummary[];
}

export type LlmConnectionKind =
  | 'anthropic'
  | 'openai-compatible'
  | 'openrouter'
  | 'deepseek'
  | 'opendesign'
  | 'opencode-go'
  | 'gemini';

export type ReasoningHistory = 'enabled' | 'tool-call-turns' | 'disabled';

export interface LlmConnectionSummary {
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
  /** How much stored assistant reasoning this connection replays between turns. */
  reasoningHistory: ReasoningHistory;
  isActive: boolean;
  /** True when this row is the chat fallback. */
  isFallback: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConnectionInput {
  name: string;
  kind: LlmConnectionKind;
  model: string;
  apiKey?: string;
  copyApiKeyFrom?: string;
  baseUrl?: string;
  supportsVision?: boolean;
  providerOrder?: string[];
  allowFallbacks?: boolean;
  quantizations?: string[];
  reasoningHistory?: ReasoningHistory;
}

/** A not-yet-saved connection's catalog request. Shared-credential kinds ignore baseUrl/apiKey;
 *  per-row kinds send whatever the operator has entered in the New form so browsing works before
 *  the first Save. */
export interface ConnectionCatalogInput {
  kind: LlmConnectionKind;
  baseUrl?: string;
  apiKey?: string;
}

export interface UpdateConnectionInput {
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

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export type ImageConnectionKind = 'runware' | 'fal-ai' | 'pollinations' | 'comfyui' | 'openai-images';
export type ImageConnectionPurpose = 'background' | 'portrait' | 'bgrm';

export interface ImageConnectionSummary {
  id: string;
  name: string;
  kind: ImageConnectionKind;
  model: string;
  baseUrl: string | null;
  width: number;
  height: number;
  samplingSteps: number;
  cfgScale: number;
  samplerName: string | null;
  purpose: ImageConnectionPurpose;
  hasApiKey: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type GroundingConnectionKind = 'gemini-grounding' | 'exa';

export interface GroundingConnectionSummary {
  id: string;
  name: string;
  kind: GroundingConnectionKind;
  model: string;
  hasApiKey: boolean;
  isActive: boolean;
  /** True when this row is the configured fallback for deep_research. */
  isFallback: boolean;
  createdAt: string;
  updatedAt: string;
}

// orchestrator/src/io/visionConnections/types.ts — named vision readers
export type VisionConnectionKind = 'opencode-go' | 'opencode' | 'gemini' | 'openrouter';

export interface VisionConnectionSummary {
  id: string;
  name: string;
  kind: VisionConnectionKind;
  model: string;
  /** Whether the shared credential this kind needs is configured. Never the key itself. */
  hasApiKey: boolean;
  /** The row that reads by default when the Vision page has no explicit selection. */
  isActive: boolean;
  /** True when the Vision page's stored primary pointer names this row. */
  isPrimary: boolean;
  /** True when the Vision page's stored fallback pointer names this row. */
  isFallback: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DecisionModelProviderKind = 'openrouter-decisions' | 'llm-connection';

export interface DecisionModelSummary {
  id: string;
  name: string;
  provider: DecisionModelProviderKind;
  connectionId: string | null;
  connectionName: string | null;
  model: string;
  /** True when this is the workspace's default Decision Model. */
  isDefault: boolean;
  updatedAt: string;
}

// orchestrator/src/server/adminServer.ts ProfileModelsResult
export interface ProfileModelsResult {
  models: { id: string; pricing?: { prompt: string; completion: string } }[];
  defaultModel: string;
}

// orchestrator/src/io/embeddingSpaces/types.ts — embedding spaces and their transfers
export type EmbeddingProviderKind = 'voyage' | 'openai';
export type EmbeddingTransferStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface EmbeddingCoverage {
  totalRows: number;
  embeddedRows: number;
  missingRows: number;
  /** ceil(characters / 4) over the rows missing the target — an estimate, not a meter reading. */
  estimatedTokens: number;
}

export interface EmbeddingTransferSummary {
  transferId: string;
  targetSpaceId: string;
  targetSpaceName: string;
  previousSpaceId: string | null;
  status: EmbeddingTransferStatus;
  totalRows: number;
  embeddedRows: number;
  /** Recomputed live while the transfer is open. */
  missingRows: number;
  estimatedTokens: number;
  processedTokens: number;
  lastError: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  completedAt: string | null;
}

export interface EmbeddingSpaceSummary {
  id: string;
  name: string;
  provider: string;
  model: string;
  dimension: number;
  isActive: boolean;
  createdAt: string;
  activatedAt: string | null;
  coverage: EmbeddingCoverage;
  /** The open transfer targeting this space, when one exists. */
  openTransfer: EmbeddingTransferSummary | null;
}

export interface EmbeddingSpacesResponse {
  spaces: EmbeddingSpaceSummary[];
  transfers: EmbeddingTransferSummary[];
}

export interface CreateEmbeddingSpaceInput {
  name: string;
  provider: EmbeddingProviderKind;
  model: string;
  dimension: number;
}
