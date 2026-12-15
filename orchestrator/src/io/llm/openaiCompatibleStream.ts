/**
 * @file orchestrator/src/io/llm/openaiCompatibleStream.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — the streaming path for any OpenAI-shaped chat completions
 * API: issues the stream request and assembles its SSE frames into LlmTurn pieces
 * @description
 * The streaming half of openaiCompatible.ts, split out because stream parsing/assembly is a
 * different concern from the non-streaming request/response translation — and because that
 * adapter is already close to the 300-line budget (principles.md §10). The request body
 * itself is not built here: openaiCompatibleWire.ts's buildRequestBody is the single request
 * shape both paths send, so a change to messages/tools/sampling can't drift between them. This
 * file owns only the transport (fetch, status check, body reader) and what the body means.
 *
 * Two details of the wire format drive the shape here. Reasoning models (DeepSeek, xAI) send
 * their thinking as `delta.reasoning_content`, OpenRouter uses `delta.reasoning`; both are relayed
 * to onReasoningDelta and accumulated into the returned `reasoning`, never appended to reply text.
 * Tool calls arrive as fragments: `delta.tool_calls[]` entries each carry an `index`, the first
 * fragment for an index carries `id`/`function.name`, and `function.arguments` is a JSON string
 * split arbitrarily across chunks. Fragments are concatenated per index and parsed only once the
 * stream ends, so two concurrent calls (index 0 and 1) never merge — the mistake a naive
 * `toolCalls[0]` accumulator makes.
 *
 * `stream_options.include_usage` makes OpenAI and OpenRouter send a final chunk with `usage` and
 * an empty `choices` array; that chunk is read before the `choices` lookup so it isn't discarded.
 *
 * @api-declaration
 * streamOpenAiCompatibleCompletion(request, onDelta, onReasoningDelta?) — POSTs the prebuilt
 *   request body with `stream: true`, resolves to { content, toolCalls, reasoning?, usage? }. If
 *   the provider ignores streaming and answers with ordinary JSON, that response is translated by
 *   openaiCompatibleWire.ts's fromOaiPayload and delivered as one onDelta (and one
 *   onReasoningDelta) call, so the caller's live buffer still ends up with the full reply. Throws
 *   on a non-ok status, a missing body, a malformed JSON data frame, or tool arguments that don't
 *   parse, naming the tool (and the truncation cause when the stream ended on
 *   `finish_reason: 'length'`). An abort (request.signal) rejects with fetch's own AbortError,
 *   untouched — never rewrapped as a provider error.
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: [per-call fragment accumulators]
 *     external_io:     [an OpenAI-compatible chat completions API]
 */

import { fetchWithRetry } from '../httpRetry.js';
import { ProviderError } from './providerError.js';
import { parseSseData } from './sse.js';
import { fromOaiPayload, toOaiUsage, type OaiResponsePayload, type OaiUsage } from './openaiCompatibleWire.js';
import type { LlmUsage, ToolCall } from './types.js';

interface OaiToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface OaiStreamChunk {
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: OaiToolCallDelta[];
    };
    finish_reason?: string | null;
  }[];
  usage?: OaiUsage | null;
  error?: { message?: string };
}

export interface OpenAiStreamResult {
  content: string;
  toolCalls: ToolCall[];
  reasoning?: string;
  usage?: LlmUsage;
}

export interface OpenAiStreamRequest {
  url: string;
  headers: Record<string, string>;
  /** Already-built JSON payload from openaiCompatibleWire.ts's buildRequestBody. */
  body: Record<string, unknown>;
  signal?: AbortSignal;
}

interface PendingToolCall {
  id: string;
  name: string;
  args: string;
}

/** One line, so a provider echoing a huge frame can't flood the error or the log. */
function preview(frame: string): string {
  return frame.length > 200 ? `${frame.slice(0, 200)}…` : frame;
}

export async function streamOpenAiCompatibleCompletion(
  request: OpenAiStreamRequest,
  onDelta: (text: string) => void,
  onReasoningDelta?: (text: string) => void,
): Promise<OpenAiStreamResult> {
  const response = await fetchWithRetry(request.url, {
    method: 'POST',
    headers: request.headers,
    // stream_options.include_usage is what makes OpenAI/OpenRouter send a final usage-only
    // chunk; without it the stream carries no token accounting at all, and principles §14's
    // gate would have nothing to meter. DeepSeek accepts it too — it is part of the OpenAI
    // schema this adapter is written against, not a vendor extension.
    body: JSON.stringify({
      ...request.body,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: request.signal,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new ProviderError(`OpenAI-compatible API error ${response.status}: ${errorBody}`, {
      status: response.status,
      provider: 'openai-compatible',
      detail: errorBody,
    });
  }
  if (!response.body) {
    throw new Error('OpenAI-compatible API returned no response body to stream');
  }

  // Some OpenAI-compatible servers ignore `stream: true` and answer with one ordinary JSON body.
  // Detecting that by content-type (not by "the first frame failed to parse") is what keeps a
  // genuinely malformed stream an error rather than something to reinterpret as JSON.
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const turn = fromOaiPayload((await response.json()) as OaiResponsePayload);
    // One full delivery per channel, so a caller that has been appending deltas all along still
    // ends up with exactly the complete reply once — never a duplicated append.
    if (turn.message.content) onDelta(turn.message.content);
    if (turn.reasoning) onReasoningDelta?.(turn.reasoning);
    return {
      content: turn.message.content,
      toolCalls: turn.toolCalls,
      reasoning: turn.reasoning,
      usage: turn.usage,
    };
  }

  let content = '';
  let reasoning = '';
  let usage: LlmUsage | undefined;
  let finishReason: string | undefined;
  const pending = new Map<number, PendingToolCall>();

  for await (const frame of parseSseData(response.body)) {
    // Trimmed: some proxies pad the payload, and `[DONE]` must still be recognised.
    if (frame.trim() === '[DONE]') break;

    let chunk: OaiStreamChunk;
    try {
      chunk = JSON.parse(frame) as OaiStreamChunk;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`OpenAI-compatible stream sent a malformed JSON data frame (${reason}): ${preview(frame)}`);
    }

    if (chunk.error?.message) {
      throw new Error(`OpenAI-compatible stream reported an error: ${chunk.error.message}`);
    }

    // The include_usage chunk arrives with choices: [] — read usage before looking for a choice.
    if (chunk.usage) usage = toOaiUsage(chunk.usage);

    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta ?? {};
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content;
      onDelta(delta.content);
    }

    const reasoningChunk = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoningChunk === 'string' && reasoningChunk.length > 0) {
      reasoning += reasoningChunk;
      onReasoningDelta?.(reasoningChunk);
    }

    for (const fragment of delta.tool_calls ?? []) {
      const index = fragment.index ?? 0;
      let call = pending.get(index);
      if (!call) {
        call = { id: '', name: '', args: '' };
        pending.set(index, call);
      }
      // id and name arrive once, on the first fragment for that index; they are assigned rather
      // than concatenated because some providers repeat them on later fragments.
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) call.name = fragment.function.name;
      if (fragment.function?.arguments) call.args += fragment.function.arguments;
    }
  }

  const toolCalls: ToolCall[] = [...pending.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => {
      let args: unknown;
      try {
        // A call with no argument fragments at all is a no-argument tool, not malformed JSON.
        args = call.args.trim() === '' ? {} : JSON.parse(call.args);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const truncationHint =
          finishReason === 'length'
            ? ' — the stream hit its max_tokens limit before the call finished; increase maxTokens or shorten the input'
            : '';
        throw new Error(
          `OpenAI-compatible stream returned malformed arguments for tool call "${call.name}"${truncationHint}: ${reason}`,
        );
      }
      return { id: call.id, name: call.name, arguments: args };
    });

  return {
    content,
    toolCalls,
    reasoning: reasoning.trim() === '' ? undefined : reasoning.trim(),
    usage,
  };
}
