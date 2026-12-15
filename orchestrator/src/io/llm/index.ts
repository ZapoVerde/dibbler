/**
 * @file orchestrator/src/io/llm/index.ts
 * @stamp 2026-07-23
 * @architectural-role IO Wrapper — connection profile selection
 * @description
 * The kind-dispatch behind every runtime provider. The connection registry resolves a named row
 * (io/llmConnections/) into an LlmProfile, and this factory turns that profile into the one
 * adapter its kind needs. The stub provider exists for local verification (see
 * scripts/verify-loop.mjs) and is intentionally not selectable here — a misconfigured deployment
 * can never accidentally boot against a provider that never talks to a real model.
 *
 * @api-declaration
 * createLlmProviderForProfile(profile: LlmProfile) — the one anthropic/openai-compatible/
 *   openrouter dispatch used by chat turns, vision, Decision Models, and plugin calls.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads process env)
 *     state_ownership: []
 *     external_io:     []
 */

import { createAnthropicLlmProvider } from './anthropic.js';
import { createOpenAiCompatibleLlmProvider } from './openaiCompatible.js';
import type { LlmProfile } from './profiles.js';
import type { LlmProvider } from './types.js';

export type { LlmMessage, LlmProvider, LlmRole, LlmTurn, ToolCall, ToolDefinition } from './types.js';
export type { LlmProfile } from './profiles.js';

export function createLlmProviderForProfile(profile: LlmProfile): LlmProvider {
  const provider =
    profile.kind === 'anthropic'
      ? createAnthropicLlmProvider({
          apiKey: profile.apiKey,
          model: profile.model,
          baseUrl: profile.baseUrl,
          supportsVision: profile.supportsVision,
        })
      : // profile.kind === 'openai-compatible' or 'openrouter'; profiles.ts guarantees baseUrl is
        // set for both. OpenRouter additionally may carry provider pinning/fallback config.
        createOpenAiCompatibleLlmProvider({
          apiKey: profile.apiKey,
          model: profile.model,
          baseUrl: profile.baseUrl!,
          modelsBaseUrl: profile.modelsBaseUrl,
          supportsVision: profile.supportsVision,
          name: profile.kind,
          provider: profile.kind === 'openrouter' ? profile.provider : undefined,
          headers: profile.headers,
          sendsThinkingDisable: profile.sendsThinkingDisable,
          reasoningHistory: profile.reasoningHistory,
        });

  // Attach the identity the usage gate logs. Kept here, in the one factory every runtime provider
  // goes through, rather than threading it through each adapter's own config.
  return {
    ...provider,
    model: profile.model,
    ...(profile.connectionId ? { connectionId: profile.connectionId } : {}),
    ...(profile.connectionName ? { connectionName: profile.connectionName } : {}),
  };
}
