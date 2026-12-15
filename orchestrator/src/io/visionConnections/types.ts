/**
 * @file orchestrator/src/io/visionConnections/types.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — named vision-reader connection contracts
 * @description
 * Shapes for the vision family: the provider kinds, the redacted row an admin surface reads, the
 * create/patch inputs, the resolved profile a reader call needs, and the store boundary. No key
 * appears in a row — every kind authenticates through a shared provider credential
 * (`opencode_go_api_key` for both OpenCode kinds, `gemini_api_key`, `openrouter_api_key`), and
 * `hasApiKey` is the only credential signal a row carries.
 *
 * The profile is deliberately an LlmProfile plus identity: a vision reader is a chat-shaped call
 * with a forced tool, so it goes through the same adapter factory as chat, and re-declaring that
 * shape here would let the two drift.
 *
 * @api-declaration
 * VisionConnectionKind, VisionConnectionRow, VisionConnectionInit, VisionConnectionPatch,
 * VisionConnectionProfile, VisionConnectionRemoveResult, VisionConnectionStore,
 * VisionConnectionDbRow.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmProfile } from '../llm/profiles.js';

/** The four kinds this family serves. There is no anthropic or generic openai-compatible kind on
 *  purpose: those need a per-row key or endpoint, and the point of this table is that a reader is
 *  one row over a credential the deployment already keeps. A legacy pointer naming one of them is
 *  cleared with a log at boot (legacyAdoption.ts) rather than given a half-configured row. */
export type VisionConnectionKind = 'opencode-go' | 'opencode' | 'gemini' | 'openrouter';

export interface VisionConnectionRow {
  id: string;
  name: string;
  kind: VisionConnectionKind;
  model: string;
  /** Whether the shared credential this kind needs is currently configured. Read-only signal for
   *  the Settings table; never the key itself. */
  hasApiKey: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VisionConnectionInit {
  name: string;
  kind: VisionConnectionKind;
  model: string;
}

export interface VisionConnectionPatch {
  name?: string;
  kind?: VisionConnectionKind;
  model?: string;
}

/** A stored row resolved for one reader call: an LlmProfile (endpoint, header, thinking quirk)
 *  plus the stable identity a caller needs for diagnostics and the stored pointer. */
export interface VisionConnectionProfile extends LlmProfile {
  connectionId: string;
  connectionName: string;
}

export type VisionConnectionRemoveResult = 'ok' | 'not_found' | 'is_active';

export interface VisionConnectionStore {
  list(): Promise<VisionConnectionRow[]>;
  create(init: VisionConnectionInit): Promise<VisionConnectionRow>;
  update(id: string, patch: VisionConnectionPatch): Promise<VisionConnectionRow | undefined>;
  remove(id: string): Promise<VisionConnectionRemoveResult>;
  activate(id: string): Promise<boolean>;
  resolveById(id: string): Promise<VisionConnectionProfile | undefined>;
  /** The one active default, or undefined when none is set. Consumers call this per use rather
   *  than caching it at boot, so switching rows/models takes effect without a restart. */
  resolveActive(): Promise<VisionConnectionProfile | undefined>;
}

/** Internal DB row shared only by the store and its mapping helpers. */
export interface VisionConnectionDbRow {
  id: string;
  name: string;
  kind: VisionConnectionKind;
  model: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}
