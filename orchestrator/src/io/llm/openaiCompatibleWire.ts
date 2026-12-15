/**
 * @file orchestrator/src/io/llm/openaiCompatibleWire.ts
 * @stamp 2026-10-21
 * @architectural-role Pure Function — translates between Dibbler's vendor-neutral LLM shapes and
 * the OpenAI-shaped chat completions wire format (request body in, response message out)
 * @description
 * Split out of openaiCompatible.ts when that file reached the 300-line budget (principles.md
 * §10): everything here is translation with no IO, so it can be shared by the non-streaming
 * adapter and asserted on without a mock fetch. The adapter keeps the fetch, status handling and
 * the public factory; this keeps the shape.
 *
 * Tool call arguments arrive as a JSON *string* in this wire format, unlike Anthropic's raw
 * object, so parsing lives here and nothing downstream needs to know which vendor shape was sent.
 *
 * Reasoning models expose their thinking as a sibling field — DeepSeek/xAI `reasoning_content`,
 * OpenRouter `reasoning` — relayed onto LlmTurn.reasoning and the turn's message, never merged
 * into content. When an assistant message carries tool calls, toOaiMessages always sends the
 * reasoning back as `reasoning_content`: DeepSeek and xAI reject the follow-up tool round without
 * it, and no connection policy can override that wire requirement. An ordinary assistant history
 * row carries it only when the connection's ReasoningHistory policy selected it: 'enabled' for
 * every reply, 'tool-call-turns' only for replies whose own turn called a tool, 'disabled' for
 * none. Tagged ` thinking` detection in plain content is deliberately not implemented here.
 *
 * @api-declaration
 * buildRequestBody(defaults, messages, tools, options) — the one request shape both complete()
 *   and completeStream() send; stream-only fields are added by the streaming transport
 * fromOaiPayload(payload) — a whole non-streaming response to LlmTurn; the single translation
 *   used by complete() and by the streaming adapter's fallback for a provider that ignores
 *   `stream: true` and answers with ordinary JSON
 * fromOaiResponse(message, finishReason?, usage?) — response message to LlmTurn, parsing tool
 *   argument JSON and naming the tool (plus the truncation cause on finish_reason 'length') if it
 *   doesn't parse
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO, no module state)
 *     state_ownership: []
 *     external_io:     []
 */

import { replaysHistoryReasoning } from './reasoningHistory.js';
import type {
  LlmCompleteOptions,
  LlmMessage,
  LlmTurn,
  LlmUsage,
  ReasoningHistory,
  ToolCall,
  ToolDefinition,
} from './types.js';

export interface OaiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface OaiContentBlock {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string };
}

interface OaiMessage {
  role: string;
  content: string | OaiContentBlock[] | null;
  tool_calls?: OaiToolCall[];
  tool_call_id?: string;
  /** DeepSeek/xAI reasoning-model field. Always set on a replayed assistant tool-call turn, and on
   *  an ordinary assistant history row only when the connection's policy selected it. */
  reasoning_content?: string;
}

export interface OaiRequestDefaults {
  model: string;
  maxTokens?: number;
  /** How much stored assistant reasoning this connection replays between turns. Absent means
   *  'tool-call-turns', the conservative default that still gives tool-heavy turns continuity.
   *  Never affects the within-turn tool-call replay described above. */
  reasoningHistory?: ReasoningHistory;
  /** Whether a forced tool call may be accompanied by `thinking: {type:'disabled'}`. On by
   *  default because DeepSeek reasoning models reject a forced tool_choice while thinking, and
   *  that is the common case this adapter serves. Turned off for providers that reject the field
   *  outright rather than ignoring it: OpenCode Go's Gemini upstream 503s the entire request on
   *  either `disabled` or `enabled`, so the field has to be absent, not set to a benign value. */
  sendsThinkingDisable?: boolean;
}

/** OpenRouter-only request routing. `allow_fallbacks` is deliberately always false on the wire:
 *  the app-level retry in openaiCompatible.ts handles the configured secondary, so OpenRouter
 *  never silently routes to an unpinned provider. */
export interface OaiProviderRouting {
  order?: string[];
  quantizations?: string[];
}

/** The usage block shared by the non-streaming response and the streaming final chunk. OpenAI and
 *  OpenRouter put cache details under `prompt_tokens_details.cached_tokens`; DeepSeek reports
 *  cache hits at the top level; reasoning models report separate reasoning output under
 *  `completion_tokens_details.reasoning_tokens`. All optional because not every compatible
 *  endpoint speaks the same subset. */
export interface OaiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
  /** DeepSeek's spelling of cache accounting. prompt_tokens already includes both buckets. */
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  /** OpenRouter reports the amount it charged here. */
  cost?: number;
  /** OpenCode Go reports cost:0 and puts the real figure here, so reading only `cost` would
   *  record every Go request as free. list_cost is the undiscounted amount; allowance is what it
   *  actually consumed from the plan. */
  opencode?: { list_cost?: number; allowance?: number };
}

export interface OaiResponsePayload {
  choices: {
    message: {
      content: string | null;
      tool_calls?: OaiToolCall[];
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    finish_reason?: string | null;
  }[];
  usage?: OaiUsage | null;
}

/** The charged amount, from whichever field this endpoint uses. OpenRouter's `cost` is what it
 *  billed; OpenCode Go sends `cost: 0` (the subscription already paid for it) and reports the
 *  real figure under `opencode`, where `allowance` is what the request consumed from the monthly
 *  plan — the number that matters for budgeting. Neither present means unknown, not free. */
function costOf(usage: OaiUsage): { costUsd?: number } {
  if (typeof usage.cost === 'number' && usage.cost > 0) return { costUsd: usage.cost };
  const allowance = usage.opencode?.allowance;
  if (typeof allowance === 'number') return { costUsd: allowance };
  const listCost = usage.opencode?.list_cost;
  if (typeof listCost === 'number') return { costUsd: listCost };
  return {};
}

/** Normalize one OpenAI-shaped usage block into LlmUsage. `prompt_tokens` is kept as the
 *  provider's total input (cached included); cached/reasoning are carried alongside as their own
 *  columns rather than subtracted here, so the usage page can show both the total and the split.
 *  Absent detail fields stay absent — a provider that doesn't report cache use must not read as
 *  a genuine zero. */
export function toOaiUsage(usage: OaiUsage): LlmUsage {
  const promptTokens =
    usage.prompt_tokens
    ?? ((usage.prompt_cache_hit_tokens ?? 0) + (usage.prompt_cache_miss_tokens ?? 0));
  const completionTokens = usage.completion_tokens ?? 0;
  const cachedInputTokens =
    usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens;
  const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage.total_tokens ?? promptTokens + completionTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...costOf(usage),
  };
}

function toOaiMessages(
  messages: LlmMessage[],
  reasoningHistory: ReasoningHistory = 'tool-call-turns',
): OaiMessage[] {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
        // Always on a tool-call round, when the provider gave us reasoning: DeepSeek/xAI require
        // their own reasoning field back to continue the same turn after a tool result.
        ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
      };
    }
    if (m.role === 'assistant' && m.reasoning && replaysHistoryReasoning(m, reasoningHistory)) {
      // A stored assistant reply. Only reaches the wire when the connection selected it; models
      // that do not use the field ignore it, which is why the policy, not a per-model check, is
      // the whole decision here.
      return { role: 'assistant', content: m.content, reasoning_content: m.reasoning };
    }
    if (m.role === 'user' && m.images && m.images.length > 0) {
      // Content becomes a block array only when images are present — every other message keeps
      // emitting a plain string exactly as before, so a non-vision-capable OpenAI-compatible
      // endpoint (which may reject an array-shaped content field outright) never sees this shape.
      const blocks: OaiContentBlock[] = [{ type: 'text', text: m.content }];
      for (const img of m.images) {
        blocks.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } });
      }
      return { role: m.role, content: blocks };
    }
    return { role: m.role, content: m.content };
  });
}

function toOaiTools(tools: ToolDefinition[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function buildRequestBody(
  defaults: OaiRequestDefaults,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  options?: LlmCompleteOptions,
  provider?: OaiProviderRouting,
): Record<string, unknown> {
  return {
    model: options?.model ?? defaults.model,
    max_tokens: options?.maxTokens ?? defaults.maxTokens ?? 16384,
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options?.topP !== undefined ? { top_p: options.topP } : {}),
    messages: toOaiMessages(messages, defaults.reasoningHistory),
    tools: tools.length > 0 ? toOaiTools(tools) : undefined,
    tool_choice: options?.forceTool
      ? { type: 'function', function: { name: options.forceTool } }
      : undefined,
    // DeepSeek-specific, harmless for most providers: reasoning models reject a forced tool_choice
    // while "thinking" — ST's own DeepSeek integration (st-source/src/endpoints/backends/
    // chat-completions.js) hits the same conflict and disables thinking the same way.
    // "Harmless for most" is not "harmless for all": OpenCode Go's Gemini upstream fails the whole
    // request on either value, so this is opt-out per profile rather than unconditional.
    ...(options?.forceTool && defaults.sendsThinkingDisable !== false ? { thinking: { type: 'disabled' } } : {}),
    ...(provider
      ? {
          provider: {
            ...(provider.order && provider.order.length > 0 ? { order: provider.order } : {}),
            allow_fallbacks: false,
            ...(provider.quantizations && provider.quantizations.length > 0
              ? { quantizations: provider.quantizations }
              : {}),
          },
        }
      : {}),
  };
}

export function fromOaiResponse(
  message: OaiResponsePayload['choices'][number]['message'],
  finishReason?: string,
  usage?: LlmUsage,
): LlmTurn {
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((tc) => {
    try {
      return { id: tc.id, name: tc.function.name, arguments: JSON.parse(tc.function.arguments) };
    } catch (err) {
      // The most common real cause here is truncation: a tool call whose arguments carry a large
      // payload (e.g. save_document's contentMarkdown) gets cut off mid-string once the response
      // hits max_tokens, leaving unparseable JSON. finish_reason === 'length' confirms that's what
      // happened instead of leaving callers to debug a bare SyntaxError.
      const reason = err instanceof Error ? err.message : String(err);
      const truncationHint =
        finishReason === 'length'
          ? ' — the response hit its max_tokens limit before the call finished; increase maxTokens or shorten the input'
          : '';
      throw new Error(`OpenAI-compatible API returned malformed arguments for tool call "${tc.function.name}"${truncationHint}: ${reason}`);
    }
  });

  // Same two vendor spellings, one field downstream. Trimmed because providers pad reasoning
  // with leading/trailing blank lines; an empty string means "gave us nothing", not "reasoned
  // to an empty thought", so it becomes undefined rather than a present-but-empty value.
  const reasoning = (message.reasoning_content ?? message.reasoning ?? '').trim();

  return {
    message: {
      role: 'assistant',
      content: message.content ?? '',
      // On the message too, not just the turn: loop.ts replays turn.message into the next
      // request of the same turn, and a reasoning model needs it back on the tool-call round.
      ...(reasoning ? { reasoning } : {}),
    },
    toolCalls,
    usage,
    ...(reasoning ? { reasoning } : {}),
  };
}

/** A whole non-streaming response to LlmTurn. Kept as its own entry point because two paths read
 *  one: complete(), and the streaming adapter's fallback for a provider that ignores
 *  `stream: true` and returns ordinary JSON. totalTokens falls back to prompt+completion for the
 *  same reason — a provider may report the parts without the sum. */
export function fromOaiPayload(payload: OaiResponsePayload): LlmTurn {
  const choice = payload.choices[0];
  if (!choice) throw new Error('OpenAI-compatible API returned no choices');

  const usage = payload.usage ? toOaiUsage(payload.usage) : undefined;
  return fromOaiResponse(choice.message, choice.finish_reason ?? undefined, usage);
}
