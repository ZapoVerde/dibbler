/**
 * @file orchestrator/src/io/llm/anthropicWire.ts
 * @stamp 2026-10-21
 * @architectural-role Pure Function — translates between Dibbler's vendor-neutral LLM shapes and
 * the Anthropic Messages API wire format (request body in, response content out)
 * @description
 * Split out of anthropic.ts for the same reasons as openaiCompatibleWire.ts: it is pure
 * translation with a single copy, shared by the non-streaming adapter, the streaming adapter's
 * fallback for a provider that ignores `stream: true`, and asserted on without a mock fetch.
 * anthropic.ts keeps the transport and the public factory.
 *
 * The vendor-specific translation is all here: system prompt as a top-level field rather than a
 * message, tool results sent back as user-role `tool_result` blocks rather than a `tool` role, and
 * tool calls as `tool_use` blocks with a raw `input` object (no JSON string to parse). Extended
 * thinking blocks are joined into LlmTurn.reasoning, never into content; signatures are carried on
 * the block but this layer has nowhere to replay them, so they are not surfaced as reasoning.
 *
 * @api-declaration
 * buildRequestBody(defaults, messages, tools, options) — the one request shape both complete()
 *   and completeStream() send; stream-only fields are added by the streaming transport
 * fromAnthropicPayload(payload) — a whole non-streaming response to LlmTurn; the single
 *   translation used by complete() and by the streaming adapter's JSON fallback
 * toAnthropicUsage(usage) — undefined when nothing was reported; input_tokens is normalized to
 *   include cache read/write so every provider's promptTokens means the same thing, and
 *   totalTokens is the sum (never a third number invented here)
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO, no module state)
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  LlmCompleteOptions,
  LlmMessage,
  LlmTurn,
  LlmUsage,
  ToolCall,
  ToolDefinition,
} from './types.js';

export interface AnthropicContentBlock {
  type: 'text' | 'tool_use' | 'tool_result' | 'image' | 'thinking';
  text?: string;
  /** Set on a 'thinking' block: the model's reasoning text for this turn. */
  thinking?: string;
  /** Set on a 'thinking' block: Anthropic's opaque replay token, never surfaced as reasoning. */
  signature?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string;
  source?: { type: 'base64'; media_type: string; data: string };
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

export interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  /** Input tokens served from the prompt cache. Not included in input_tokens. */
  cache_read_input_tokens?: number;
  /** Input tokens written to the prompt cache. Not included in input_tokens. */
  cache_creation_input_tokens?: number;
}

export interface AnthropicResponsePayload {
  content: AnthropicContentBlock[];
  usage?: AnthropicUsage;
}

export interface AnthropicRequestDefaults {
  model: string;
  maxTokens?: number;
}

function toAnthropicMessages(messages: LlmMessage[]): {
  system: string | undefined;
  messages: AnthropicMessage[];
} {
  const system = messages.find((m) => m.role === 'system')?.content;
  const rest = messages.filter((m) => m.role !== 'system');

  const anthropicMessages: AnthropicMessage[] = rest.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }],
      };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      // Reconstruct the original tool_use blocks the API sent, not just the leftover text —
      // a follow-up tool_result is only valid if it points back at a tool_use block that
      // actually appears in a preceding assistant turn.
      const blocks: AnthropicContentBlock[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const call of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments });
      }
      return { role: 'assistant', content: blocks };
    }
    if (m.role === 'user' && m.images && m.images.length > 0) {
      // Images precede the text block — Anthropic has no ordering requirement here, but this
      // matches how a human would describe "here's a photo, and here's my question about it."
      const blocks: AnthropicContentBlock[] = m.images.map((img) => ({
        type: 'image',
        source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
      }));
      blocks.push({ type: 'text', text: m.content });
      return { role: 'user', content: blocks };
    }
    return {
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: [{ type: 'text', text: m.content }],
    };
  });

  return { system, messages: anthropicMessages };
}

function toAnthropicTools(tools: ToolDefinition[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

export function buildRequestBody(
  defaults: AnthropicRequestDefaults,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  options?: LlmCompleteOptions,
): Record<string, unknown> {
  const { system, messages: anthropicMessages } = toAnthropicMessages(messages);
  return {
    model: options?.model ?? defaults.model,
    max_tokens: options?.maxTokens ?? defaults.maxTokens ?? 16384,
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options?.topP !== undefined ? { top_p: options.topP } : {}),
    system,
    messages: anthropicMessages,
    tools: tools.length > 0 ? toAnthropicTools(tools) : undefined,
    tool_choice: options?.forceTool ? { type: 'tool', name: options.forceTool } : undefined,
  };
}

export function toAnthropicUsage(usage: AnthropicUsage | undefined): LlmUsage | undefined {
  if (!usage) return undefined;
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const completion = usage.output_tokens ?? 0;
  if (input === 0 && cacheRead === 0 && cacheWrite === 0 && completion === 0) return undefined;
  // Anthropic reports cache reads/writes outside input_tokens. Fold them into promptTokens so
  // promptTokens is total input for every provider; keep the split alongside for reporting.
  const prompt = input + cacheRead + cacheWrite;
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: prompt + completion,
    ...(cacheRead > 0 ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
  };
}

export function fromAnthropicPayload(payload: AnthropicResponsePayload): LlmTurn {
  const text = payload.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');

  const toolCalls: ToolCall[] = payload.content
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id ?? '', name: b.name ?? '', arguments: b.input }));

  // Multiple thinking blocks are only possible with interleaved thinking; joining with a blank
  // line keeps two separate stretches of reasoning from running together into one sentence.
  const reasoning = payload.content
    .filter((b) => b.type === 'thinking')
    .map((b) => b.thinking ?? '')
    .join('\n\n')
    .trim();

  return {
    message: { role: 'assistant', content: text },
    toolCalls,
    usage: toAnthropicUsage(payload.usage),
    ...(reasoning ? { reasoning } : {}),
  };
}
