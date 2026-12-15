/**
 * @file orchestrator/src/io/llm/liveProvider.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the process-wide LLM provider that resolves its connection per call
 * @description
 * The composition root used to build one gated provider from the active connection at boot and hand
 * that instance to every consumer: the HTTP server, every plugin, chat memory, and the agent-routine
 * dispatcher. A credential rotated in Settings therefore did not reach any of them until the next
 * process start, which is why the credential route had to restart the orchestrator.
 *
 * This façade replaces that singleton. Every `complete` / `completeStream` call resolves the active
 * row from `llm_connections` and builds a fresh provider from it. The per-call provider is gated the
 * same way as before, so `llm_calls` metering, the agent-routine caps, the circuit breaker and the
 * configured fallback all keep their existing behaviour — the only thing that changes is when the
 * connection profile (and therefore its decrypted API key) is read.
 *
 * A chat with its own connection override still builds a throwaway gated provider in
 * server/chatTurnPreparation.ts. That path was already live; it does not go through this façade.
 *
 * `supportsVision`, `model`, `connectionId` and `connectionName` are the boot-time row's values,
 * because they are `readonly` scalar properties. The one image gate in the turn path reads those
 * from the turn's own resolved provider (`chatTurnSetup.ts`), not from this façade, so a connection
 * switch is still correct. Do not add a new caller that treats the façade's scalars as live state.
 *
 * @api-declaration
 * createLiveLlmProvider(deps) — an LlmProvider whose calls always use the currently active
 *   connection and credential
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, credential decryption, delegates to the provider)
 *     state_ownership: []
 *     external_io:     [Postgres (via the connection store), whichever provider it resolves]
 */

import type { OrchestratorSettingsStore } from '../orchestratorSettings.js';
import type { PostgresClient } from '../postgres.js';
import type { LlmConnectionProfile, LlmConnectionStore } from '../llmConnections/types.js';
import { createConnectionFallbackResolver } from './fallbackProvider.js';
import { createLlmProviderForProfile } from './index.js';
import { createGatedLlmProvider } from './llmGate.js';
import type { LlmCompleteOptions, LlmMessage, LlmProvider, LlmTurn, ToolDefinition } from './types.js';

export interface LiveLlmProviderDeps {
  db: PostgresClient;
  settings: OrchestratorSettingsStore;
  llmConnections: LlmConnectionStore;
  /** The row that was active at boot. Used only for the façade's scalar identity, never for a call. */
  initial: LlmConnectionProfile;
}

export function createLiveLlmProvider(deps: LiveLlmProviderDeps): LlmProvider {
  async function resolve(): Promise<LlmProvider> {
    const active = await deps.llmConnections.resolveActive();
    if (!active) {
      throw new Error('no active LLM connection is configured — activate one in Settings → Connections');
    }
    return createGatedLlmProvider(createLlmProviderForProfile(active), deps.db, deps.settings, {
      resolveFallback: createConnectionFallbackResolver(deps.llmConnections, deps.settings),
    });
  }

  return {
    name: 'live',
    model: deps.initial.model,
    ...(deps.initial.connectionId ? { connectionId: deps.initial.connectionId } : {}),
    ...(deps.initial.connectionName ? { connectionName: deps.initial.connectionName } : {}),
    supportsVision: deps.initial.supportsVision,

    async complete(
      messages: LlmMessage[],
      tools: ToolDefinition[],
      options?: LlmCompleteOptions,
    ): Promise<LlmTurn> {
      return (await resolve()).complete(messages, tools, options);
    },

    async completeStream(
      messages: LlmMessage[],
      tools: ToolDefinition[],
      onDelta: (text: string) => void,
      options?: LlmCompleteOptions,
      onReasoningDelta?: (text: string) => void,
    ): Promise<LlmTurn> {
      const provider = await resolve();
      if (!provider.completeStream) {
        throw new Error(
          `the active LLM connection "${provider.connectionName ?? provider.name}" does not support streaming`,
        );
      }
      return provider.completeStream(messages, tools, onDelta, options, onReasoningDelta);
    },

    async listModels() {
      const active = await deps.llmConnections.resolveActive();
      if (!active) return [];
      const provider = createLlmProviderForProfile(active);
      return provider.listModels ? provider.listModels() : [{ id: active.model }];
    },
  };
}
