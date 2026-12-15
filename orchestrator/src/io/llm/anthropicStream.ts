/**
 * @file orchestrator/src/io/llm/anthropicStream.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — the streaming path for the Anthropic Messages API: issues the
 * stream request and assembles its SSE content blocks into LlmTurn pieces
 * @description
 * The streaming half of anthropic.ts, split out for the same reasons as
 * openaiCompatibleStream.ts: a different concern, and the non-streaming adapter keeps its budget
 * (principles.md §10). The request body is built by anthropic.ts and passed in, so messages,
 * tools and sampling have exactly one shape across both paths.
 *
 * Anthropic's stream is content-block oriented rather than delta oriented. `content_block_start`
 * announces a block at an `index` (text, thinking, or tool_use), every following
 * `content_block_delta` applies to that index, and `content_block_stop` closes it. Tool inputs do
 * not arrive as a JSON object: each `input_json_delta` carries a `partial_json` fragment, so the
 * block's `input` is only parseable once all its fragments are concatenated at the end. Thinking
 * arrives as `thinking_delta` (relayed to onReasoningDelta, never mixed into text) and
 * `signature_delta`, which is an opaque verification token, not reasoning — it is deliberately
 * dropped rather than leaked into either channel.
 *
 * Usage is split across two events — `message_start` carries `input_tokens`, `message_delta`
 * carries the final `output_tokens` (and `stop_reason`) — so it can only be reported once the
 * stream has ended. `usage` is left undefined when neither event reported any, matching the
 * non-streaming adapter's refusal to invent a number.
 *
 * @api-declaration
 * streamAnthropicCompletion(request, onDelta, onReasoningDelta?) — POSTs the prebuilt request
 *   body with `stream: true` and `accept: text/event-stream`, resolves to
 *   { content, toolCalls, reasoning?, usage? }. If the provider ignores streaming and answers
 *   with ordinary JSON, that response is translated by anthropicWire.ts's fromAnthropicPayload and
 *   delivered as one onDelta (and one onReasoningDelta) call, so the caller's live buffer still
 *   ends up with the full reply. Throws on a non-ok status, a missing body, a malformed JSON data
 *   frame, a provider `error` event, or a tool_use block whose concatenated partial_json doesn't
 *   parse (with a truncation hint when stop_reason is 'max_tokens'). An abort (request.signal)
 *   rejects with fetch's own AbortError, untouched.
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: [per-call content-block accumulators]
 *     external_io:     [Anthropic Messages API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { ProviderError } from './providerError.js';
import { parseSseData } from './sse.js';
import {
  fromAnthropicPayload,
  toAnthropicUsage,
  type AnthropicResponsePayload,
  type AnthropicUsage,
} from './anthropicWire.js';
import type { LlmUsage, ToolCall } from './types.js';

interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  message?: { usage?: AnthropicUsage };
  content_block?: {
    type?: string;
    id?: string;
    name?: string;
    text?: string;
    thinking?: string;
    input?: unknown;
  };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: AnthropicUsage;
  error?: { type?: string; message?: string };
}

interface BlockState {
  type: string;
  id: string;
  name: string;
  text: string;
  thinking: string;
  json: string;
  /** content_block_start's `input` (Anthropic sends `{}`), used when no partial_json follows. */
  initialInput: unknown;
}

export interface AnthropicStreamResult {
  content: string;
  toolCalls: ToolCall[];
  reasoning?: string;
  usage?: LlmUsage;
}

export interface AnthropicStreamRequest {
  url: string;
  headers: Record<string, string>;
  /** Already-built JSON payload from anthropic.ts's buildRequestBody. */
  body: Record<string, unknown>;
  signal?: AbortSignal;
}

function preview(frame: string): string {
  return frame.length > 200 ? `${frame.slice(0, 200)}…` : frame;
}

export async function streamAnthropicCompletion(
  request: AnthropicStreamRequest,
  onDelta: (text: string) => void,
  onReasoningDelta?: (text: string) => void,
): Promise<AnthropicStreamResult> {
  const response = await fetchWithRetry(request.url, {
    method: 'POST',
    headers: { ...request.headers, accept: 'text/event-stream' },
    body: JSON.stringify({ ...request.body, stream: true }),
    signal: request.signal,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new ProviderError(`Anthropic API error ${response.status}: ${errorBody}`, {
      status: response.status,
      provider: 'anthropic',
      detail: errorBody,
    });
  }
  if (!response.body) {
    throw new Error('Anthropic API returned no response body to stream');
  }

  // A provider that ignores `stream: true` answers with one ordinary JSON body. The content-type
  // is the signal — a malformed SSE frame must stay an error, not be reinterpreted as JSON.
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const turn = fromAnthropicPayload((await response.json()) as AnthropicResponsePayload);
    // Delivered once per channel: a caller appending deltas ends with exactly one full reply.
    if (turn.message.content) onDelta(turn.message.content);
    if (turn.reasoning) onReasoningDelta?.(turn.reasoning);
    return {
      content: turn.message.content,
      toolCalls: turn.toolCalls,
      reasoning: turn.reasoning,
      usage: turn.usage,
    };
  }

  const blocks = new Map<number, BlockState>();
  let reportedUsage: AnthropicUsage | undefined;
  let stopReason: string | undefined;

  for await (const frame of parseSseData(response.body)) {
    let event: AnthropicStreamEvent;
    try {
      event = JSON.parse(frame) as AnthropicStreamEvent;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Anthropic stream sent a malformed JSON data frame (${reason}): ${preview(frame)}`);
    }

    switch (event.type) {
      case 'message_start': {
        if (event.message?.usage) reportedUsage = { ...reportedUsage, ...event.message.usage };
        break;
      }
      case 'content_block_start': {
        const block = event.content_block ?? {};
        blocks.set(event.index ?? 0, {
          type: block.type ?? 'text',
          id: block.id ?? '',
          name: block.name ?? '',
          text: block.text ?? '',
          thinking: block.thinking ?? '',
          json: '',
          initialInput: block.input,
        });
        break;
      }
      case 'content_block_delta': {
        const block = blocks.get(event.index ?? 0);
        if (!block) break; // a delta for a block we never saw announced — nothing to attach it to
        const delta = event.delta ?? {};
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
          block.text += delta.text;
          onDelta(delta.text);
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
          block.thinking += delta.thinking;
          onReasoningDelta?.(delta.thinking);
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          block.json += delta.partial_json;
        }
        // signature_delta and anything else: intentionally ignored (see preamble).
        break;
      }
      case 'content_block_stop': {
        break; // blocks are finalized together below, in index order
      }
      case 'message_delta': {
        if (event.usage) reportedUsage = { ...reportedUsage, ...event.usage };
        if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
        break;
      }
      case 'error': {
        const detail = event.error?.message ?? 'unknown error';
        throw new Error(`Anthropic stream reported an error: ${detail}`);
      }
      default:
        break; // message_stop, ping — no state to record
    }
  }

  const ordered = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block);

  const content = ordered
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');

  const thinking = ordered
    .filter((block) => block.type === 'thinking')
    .map((block) => block.thinking)
    .join('\n\n')
    .trim();

  const toolCalls: ToolCall[] = ordered
    .filter((block) => block.type === 'tool_use')
    .map((block) => {
      let args: unknown;
      try {
        args = block.json.trim() === '' ? (block.initialInput ?? {}) : JSON.parse(block.json);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const truncationHint =
          stopReason === 'max_tokens'
            ? ' — the response hit its max_tokens limit before the call finished; increase maxTokens or shorten the input'
            : '';
        throw new Error(
          `Anthropic stream returned malformed input for tool call "${block.name}"${truncationHint}: ${reason}`,
        );
      }
      return { id: block.id, name: block.name, arguments: args };
    });

  const usage = toAnthropicUsage(reportedUsage);

  return { content, toolCalls, reasoning: thinking === '' ? undefined : thinking, usage };
}
