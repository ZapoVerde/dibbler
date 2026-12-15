/**
 * @file orchestrator/src/io/llm/anthropic.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — LlmProvider adapter for the Anthropic Messages API (transport
 * and public factory; the wire translation lives in anthropicWire.ts)
 * @description
 * Translates the vendor-neutral LlmProvider contract onto Anthropic's specific request/response
 * shape: system prompt as a top-level field rather than a message, tool results sent back as
 * user-role `tool_result` content blocks rather than a `tool` role, tool calls arriving as
 * `tool_use` content blocks rather than a separate field. All of that stays inside
 * io/llm/anthropicWire.ts — per principles.md §6, nothing outside io/llm/ may know this
 * vendor's shape exists. This file owns the fetch, the status check and the provider factory;
 * the streaming transport is anthropicStream.ts, sharing buildRequestBody so the two paths can't
 * drift, and keeping each file under the 300-line budget (principles.md §10).
 *
 * A user message carrying LlmMessage.images becomes an `image` content block per image (base64,
 * as Anthropic's Messages API expects), prepended before the text block — config.supportsVision
 * is set from the resolved LlmProfile (io/llm/profiles.ts) by index.ts's
 * createLlmProviderForProfile, never inferred here; server/httpServer.ts is what actually gates a
 * turn on it before any message reaches this file.
 *
 * The response's own `usage.input_tokens`/`output_tokens` are relayed onto LlmTurn.usage
 * unchanged (summed for totalTokens) — principles.md §14's gate is what actually does anything
 * with them, this file just reports what Anthropic reported. Extended thinking arrives as
 * `thinking` content blocks and is relayed onto LlmTurn.reasoning, never merged into content; it
 * is not put on the turn's message, because replaying thinking to Anthropic requires the block's
 * signature, which this layer does not carry forward.
 *
 * Aborting (options.signal) rejects with fetch's own AbortError: httpRetry.ts never retries an
 * abort, and nothing here rewraps it.
 *
 * @api-declaration
 * createAnthropicLlmProvider(config: AnthropicConfig) — config.apiKey and config.model are
 *   required and read from env by io/llm/index.ts, never hardcoded here. Implements both
 *   complete() and completeStream().
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [Anthropic Messages API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { ProviderError } from './providerError.js';
import { streamAnthropicCompletion } from './anthropicStream.js';
import { buildRequestBody, fromAnthropicPayload, type AnthropicResponsePayload } from './anthropicWire.js';
import type {
  LlmCompleteOptions,
  LlmMessage,
  LlmProvider,
  LlmTurn,
  ToolDefinition,
} from './types.js';

export interface AnthropicConfig {
  apiKey: string;
  model: string;
  apiVersion?: string;
  baseUrl?: string;
  maxTokens?: number;
  supportsVision?: boolean;
}

export function createAnthropicLlmProvider(config: AnthropicConfig): LlmProvider {
  const baseUrl = config.baseUrl ?? 'https://api.anthropic.com';
  const apiVersion = config.apiVersion ?? '2023-06-01';
  const url = `${baseUrl}/v1/messages`;
  const headers = {
    'content-type': 'application/json',
    'x-api-key': config.apiKey,
    'anthropic-version': apiVersion,
  };
  const defaults = { model: config.model, maxTokens: config.maxTokens };

  return {
    name: 'anthropic',
    supportsVision: config.supportsVision ?? false,
    async complete(
      messages: LlmMessage[],
      tools: ToolDefinition[],
      options?: LlmCompleteOptions,
    ): Promise<LlmTurn> {
      const response = await fetchWithRetry(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildRequestBody(defaults, messages, tools, options)),
        signal: options?.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw new ProviderError(`Anthropic API error ${response.status}: ${body}`, {
          status: response.status,
          provider: 'anthropic',
          detail: body,
        });
      }

      return fromAnthropicPayload((await response.json()) as AnthropicResponsePayload);
    },
    async completeStream(
      messages: LlmMessage[],
      tools: ToolDefinition[],
      onDelta: (text: string) => void,
      options?: LlmCompleteOptions,
      onReasoningDelta?: (text: string) => void,
    ): Promise<LlmTurn> {
      const result = await streamAnthropicCompletion(
        { url, headers, body: buildRequestBody(defaults, messages, tools, options), signal: options?.signal },
        onDelta,
        onReasoningDelta,
      );
      return {
        message: { role: 'assistant', content: result.content },
        toolCalls: result.toolCalls,
        usage: result.usage,
        reasoning: result.reasoning,
      };
    },
  };
}
