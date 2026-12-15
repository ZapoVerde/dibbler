/**
 * @file orchestrator/src/io/llm/openaiCompatible/provider.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the LlmProvider factory and its primary/fallback request path
 * @description
 * One adapter instead of one per vendor, since the request/response shape itself — not the
 * vendor — is what needs translating. baseUrl is required config, not defaulted, so switching
 * between OpenRouter and a provider's native endpoint (e.g. DeepSeek directly) is a config
 * change, per principles.md §6. This file owns transport: the fetch, the status check, and the
 * public provider factory. The wire translation itself — including tool call arguments arriving
 * as a JSON string rather than Anthropic's raw object — lives in openaiCompatibleWire.ts, and the
 * streaming transport in openaiCompatibleStream.ts, so all three stay under the 300-line budget
 * (principles.md §10) without duplicating the request shape: buildRequestBody is what both
 * complete() and completeStream() send.
 *
 * The response's own `usage.prompt_tokens`/`completion_tokens`/`total_tokens` are relayed onto
 * LlmTurn.usage unchanged — principles.md §14's gate is what actually does anything with them,
 * this file just reports what the upstream API reported.
 *
 * Reasoning models (DeepSeek/xAI `reasoning_content`, OpenRouter `reasoning`) have that field
 * relayed onto LlmTurn.reasoning. A tool-call round always replays it; a stored history row does so
 * only when this connection's ReasoningHistory policy selects it. See openaiCompatibleWire.ts's
 * preamble for both rules. Aborting (options.signal) rejects with fetch's own
 * AbortError: httpRetry.ts never retries an abort, and nothing here rewraps it.
 *
 * config.supportsVision is set from the resolved LlmProfile (io/llm/profiles.ts) by index.ts's
 * createLlmProviderForProfile, never inferred here; server/httpServer.ts is what actually gates a
 * turn on it before any message reaches this file.
 *
 * The blank-turn/abort/error judgements the fallback path makes live in ./model.ts; the catalogs
 * it exposes live in ./models.ts.
 *
 * @api-declaration
 * createOpenAiCompatibleLlmProvider(config: OpenAiCompatibleConfig) — apiKey, model, and baseUrl
 *   are all required and read from env by io/llm/index.ts, never hardcoded here. Implements both
 *   complete() and completeStream().
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [an OpenAI-compatible chat completions API]
 */

import { fetchWithRetry } from '../../httpRetry.js';
import { log } from '../../logger.js';
import { ProviderError } from '../providerError.js';
import { streamOpenAiCompatibleCompletion } from '../openaiCompatibleStream.js';
import { buildRequestBody, fromOaiPayload, type OaiProviderRouting, type OaiResponsePayload } from '../openaiCompatibleWire.js';
import type {
  LlmCompleteOptions,
  LlmMessage,
  LlmProvider,
  LlmTurn,
  ToolDefinition,
} from '../types.js';
import { errorMessage, isAbortError, isBlankLlmTurn } from './model.js';
import { listOpenAiCompatibleModelProviders, listOpenAiCompatibleModels } from './models.js';
import type { OpenAiCompatibleConfig } from './types.js';

export function createOpenAiCompatibleLlmProvider(config: OpenAiCompatibleConfig): LlmProvider {
  const url = `${config.baseUrl}/chat/completions`;
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...config.headers,
  };
  const defaults = {
    model: config.model,
    maxTokens: config.maxTokens,
    sendsThinkingDisable: config.sendsThinkingDisable,
    reasoningHistory: config.reasoningHistory,
  };
  const fallbackOrder =
    config.provider?.allowFallbacks && config.provider.order && config.provider.order.length >= 2
      ? ([config.provider.order[0], config.provider.order[1]] as const)
      : undefined;

  function routingFor(order?: string[]): OaiProviderRouting | undefined {
    if (!config.provider) return undefined;
    return { order: order ?? config.provider.order, quantizations: config.provider.quantizations };
  }

  async function completeOnce(
    messages: LlmMessage[],
    tools: ToolDefinition[],
    options: LlmCompleteOptions | undefined,
    order?: string[],
  ): Promise<LlmTurn> {
    const response = await fetchWithRetry(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildRequestBody(defaults, messages, tools, options, routingFor(order))),
      signal: options?.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      throw new ProviderError(`OpenAI-compatible API error ${response.status}: ${body}`, {
        status: response.status,
        provider: 'openai-compatible',
        detail: body,
      });
    }
    return fromOaiPayload((await response.json()) as OaiResponsePayload);
  }

  async function completeStreamOnce(
    messages: LlmMessage[],
    tools: ToolDefinition[],
    onDelta: (text: string) => void,
    options: LlmCompleteOptions | undefined,
    onReasoningDelta: ((text: string) => void) | undefined,
    order?: string[],
  ): Promise<LlmTurn> {
    const result = await streamOpenAiCompatibleCompletion(
      {
        url,
        headers,
        body: buildRequestBody(defaults, messages, tools, options, routingFor(order)),
        signal: options?.signal,
      },
      onDelta,
      onReasoningDelta,
    );
    return {
      message: {
        role: 'assistant',
        content: result.content,
        ...(result.reasoning ? { reasoning: result.reasoning } : {}),
      },
      toolCalls: result.toolCalls,
      usage: result.usage,
      reasoning: result.reasoning,
    };
  }

  return {
    name: config.name ?? 'openai-compatible',
    supportsVision: config.supportsVision ?? false,
    async complete(messages, tools, options) {
      if (!fallbackOrder) return completeOnce(messages, tools, options, config.provider?.order);
      try {
        const turn = await completeOnce(messages, tools, options, [fallbackOrder[0]]);
        if (!isBlankLlmTurn(turn)) return turn;
        log.warn(
          `openai-compatible: primary provider "${fallbackOrder[0]}" returned a blank reply, retrying via fallback "${fallbackOrder[1]}"`,
        );
      } catch (err) {
        if (isAbortError(err)) throw err;
        log.warn(
          `openai-compatible: primary provider "${fallbackOrder[0]}" failed, retrying via fallback "${fallbackOrder[1]}"`,
          { error: errorMessage(err) },
        );
      }
      return completeOnce(messages, tools, options, [fallbackOrder[1]]);
    },
    async completeStream(messages, tools, onDelta, options, onReasoningDelta) {
      if (!fallbackOrder) {
        return completeStreamOnce(messages, tools, onDelta, options, onReasoningDelta, config.provider?.order);
      }
      // Once any real content or reasoning has gone to the caller, a retry could never be
      // reconciled with what they already saw; the fallback only fires on a blank/failed primary.
      let relayedNonBlank = false;
      try {
        const turn = await completeStreamOnce(
          messages,
          tools,
          (delta) => {
            if (delta.trim() !== '') relayedNonBlank = true;
            onDelta(delta);
          },
          options,
          (reasoningDelta) => {
            if (reasoningDelta.trim() !== '') relayedNonBlank = true;
            onReasoningDelta?.(reasoningDelta);
          },
          [fallbackOrder[0]],
        );
        if (relayedNonBlank) return turn;
        log.warn(
          `openai-compatible: primary provider "${fallbackOrder[0]}" streamed a blank reply, retrying via fallback "${fallbackOrder[1]}"`,
        );
      } catch (err) {
        if (isAbortError(err)) throw err;
        if (relayedNonBlank) throw err; // partial content already sent — surface, never double-send
        log.warn(
          `openai-compatible: primary provider "${fallbackOrder[0]}" stream failed, retrying via fallback "${fallbackOrder[1]}"`,
          { error: errorMessage(err) },
        );
      }
      return completeStreamOnce(messages, tools, onDelta, options, onReasoningDelta, [fallbackOrder[1]]);
    },
    listModels: () => listOpenAiCompatibleModels(config),
    listProviders: (modelId: string) => listOpenAiCompatibleModelProviders(config, modelId),
  };
}
