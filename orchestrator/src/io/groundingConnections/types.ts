/**
 * @file orchestrator/src/io/groundingConnections/types.ts
 * @stamp 2026-11-08
 * @architectural-role Pure Function — named grounding connection contracts
 * @description
 * Shapes for the grounding family: the provider kinds, the redacted row an admin surface reads,
 * the create/patch inputs, and the store boundary. A grounding row answers a research query with
 * a cited synthesis; it is not a chat transport, which is why it has its own family instead of a
 * llm_connections.kind. No key appears in a row — every kind authenticates through the shared
 * provider credential in provider_credentials (`gemini-grounding` -> `gemini_api_key`).
 *
 * @api-declaration
 * GroundingConnectionKind, GroundingConnectionRow, GroundingConnectionInit,
 * GroundingConnectionPatch, GroundingConnectionProfile, GroundingConnectionStore,
 * GroundingConnectionDbRow.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
export type GroundingConnectionKind = 'gemini-grounding' | 'exa';

export interface GroundingConnectionRow {
  id: string;
  name: string;
  kind: GroundingConnectionKind;
  model: string;
  /** Whether the shared credential this kind needs is currently configured. Read-only signal for
   *  the Settings table; never the key itself. */
  hasApiKey: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GroundingConnectionInit {
  name: string;
  kind: GroundingConnectionKind;
  model: string;
}

export interface GroundingConnectionPatch {
  name?: string;
  kind?: GroundingConnectionKind;
  model?: string;
}

/** A stored row resolved for a research call, including the shared key when one is configured. */
export interface GroundingConnectionProfile {
  id: string;
  name: string;
  kind: GroundingConnectionKind;
  model: string;
  apiKey: string | null;
}

export type GroundingConnectionRemoveResult = 'ok' | 'not_found' | 'is_active';

export interface GroundingConnectionStore {
  list(): Promise<GroundingConnectionRow[]>;
  create(init: GroundingConnectionInit): Promise<GroundingConnectionRow>;
  update(id: string, patch: GroundingConnectionPatch): Promise<GroundingConnectionRow | undefined>;
  remove(id: string): Promise<GroundingConnectionRemoveResult>;
  activate(id: string): Promise<boolean>;
  resolveById(id: string): Promise<GroundingConnectionProfile | undefined>;
  /** The one active default, or undefined when none is set. Consumers call this per use rather
   *  than caching it at boot, so switching rows/models takes effect without a restart. */
  resolveActive(): Promise<GroundingConnectionProfile | undefined>;
}

/** Internal DB row shared only by the store and its mapping helpers. */
export interface GroundingConnectionDbRow {
  id: string;
  name: string;
  kind: GroundingConnectionKind;
  model: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}
