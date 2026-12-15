/**
 * @file orchestrator/src/io/llm/openaiCompatible/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the OpenAI-compatible adapter's public configuration shape
 * @description
 * The one type every module under openaiCompatible/ shares: what a caller must supply to build an
 * adapter for an OpenAI-shaped chat completions API. Nothing here reads env, network, or config —
 * io/llm/index.ts resolves a profile into this shape and passes it in.
 *
 * There are deliberately two `OpenAiCompatibleConfig` declarations below. They are not a
 * duplicate shape with a misleading name: TypeScript merges same-name `interface` declarations in
 * one module, so a single type carries every member. The first block is the transport/catalog
 * half (baseUrl, modelsBaseUrl); the second is the adapter's identity and wire options (name,
 * headers, sendsThinkingDisable). They were split this way in the original file and must stay in
 * the same module to keep merging — if either block moves to its own module the type silently
 * loses half its fields. A reviewer should read them as one interface.
 *
 * @api-declaration
 * OpenAiCompatibleConfig — apiKey, model, and baseUrl required; optional modelsBaseUrl,
 *   maxTokens, supportsVision, name, headers, sendsThinkingDisable, and OpenRouter provider
 *   pinning (order/allowFallbacks/quantizations)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ReasoningHistory } from '../types.js';

export interface OpenAiCompatibleConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  /** How much stored assistant reasoning this connection replays between turns. Absent means
   *  'tool-call-turns'. See openaiCompatibleWire.ts's OaiRequestDefaults. */
  reasoningHistory?: ReasoningHistory;
  /** Base URL for the live GET /models catalog when it differs from the chat endpoint. OpenCode
   *  Go serves chat on inference/go and its catalog on zen/go, so one config cannot carry both
   *  through `baseUrl` alone. Absent means "list models from baseUrl". */
  modelsBaseUrl?: string;
  maxTokens?: number;
  supportsVision?: boolean;
  /** OpenRouter provider pinning. `order` is [primary, optional fallback]; the request itself
   *  always pins one provider (allow_fallbacks: false on the wire), and an opt-in app-level retry
   *  re-sends to the second entry once if the primary fails or returns a blank turn. Ignored by
   *  non-OpenRouter endpoints that don't understand the field. */
  provider?: {
    order?: string[];
    allowFallbacks: boolean;
    quantizations?: string[];
  };
}

// Declaration merging, not a second type: this block adds the adapter identity and wire options
// to the config above. Keep both in this one module (see the preamble).
export interface OpenAiCompatibleConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  maxTokens?: number;
  supportsVision?: boolean;
  /** Display/telemetry name for the adapter (e.g. "openrouter" vs "openai-compatible"). */
  name?: string;
  /** Extra request headers from the profile (gateways that route on one, e.g. OpenCode Go's
   *  x-opencode-session). Merged over the defaults, so a profile cannot accidentally drop the
   *  Authorization header by omitting it. */
  headers?: Record<string, string>;
  /** Default true. False stops the adapter sending `thinking: {type:'disabled'}` alongside a
   *  forced tool call — required for providers that reject the field instead of ignoring it
   *  (OpenCode Go's Gemini upstream 503s the whole request either way). */
  sendsThinkingDisable?: boolean;
  /** OpenRouter provider pinning. `order` is [primary, optional fallback]; the request itself
   *  always pins one provider (allow_fallbacks: false on the wire), and an opt-in app-level retry
   *  re-sends to the second entry once if the primary fails or returns a blank turn. Ignored by
   *  non-OpenRouter endpoints that don't understand the field. */
  provider?: {
    order?: string[];
    allowFallbacks: boolean;
    quantizations?: string[];
  };
}
