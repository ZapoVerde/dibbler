/**
 * @file orchestrator/src/io/llm/fallbackProvider.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — resolve the configured chat fallback connection
 * @description
 * The one reader of orchestrator_settings' fallback_llm_connection_id. Returned as a lazy
 * resolver rather than a provider: llmGate only asks for it after the primary fails (or is known
 * circuit-open), so the happy path pays no extra settings query, and rotating the setting takes
 * effect on the next failure without a restart.
 *
 * A missing row, a deleted connection, or a malformed id resolves to undefined — "no fallback" —
 * rather than throwing. The primary's own error is the useful one in that case.
 *
 * @api-declaration
 * createConnectionFallbackResolver(llmConnections, settings) -> () => Promise<LlmProvider | undefined>
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the settings and connection stores)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { LlmConnectionStore } from '../llmConnections/types.js';
import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import { createLlmProviderForProfile } from './index.js';
import type { LlmProvider } from './types.js';

export function createConnectionFallbackResolver(
  llmConnections: LlmConnectionStore,
  settings: OrchestratorSettingsStore,
): () => Promise<LlmProvider | undefined> {
  return async () => {
    const id = await settings.get('fallback_llm_connection_id');
    if (!id) return undefined;
    const connection = await llmConnections.resolveById(id).catch(() => undefined);
    return connection ? createLlmProviderForProfile(connection) : undefined;
  };
}
