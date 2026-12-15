/**
 * @file frontend/src/api/chatStream.ts
 * @stamp 2026-10-22
 * @architectural-role IO Wrapper — reads one SSE chat-completion response and turns its frames into
 * callbacks plus an accumulated result
 * @description
 * The client-side counterpart of orchestrator/src/server/chatCompletionStream.ts, and the only
 * place the browser knows what a `data: {...}` frame means. It owns three things and nothing else:
 * splitting the response body into SSE events (CRLF, blank-line event boundaries, multi-line data,
 * comment lines), routing the standard OpenAI chunk fields to callbacks, and recognizing Dibbler's
 * two control frames. It never decides whether a turn is an error, never touches React state, and
 * never fetches anything — client.ts owns the request, ChatView owns the rendering.
 *
 * Frames understood:
 *   - `choices[0].delta.content`         -> onDelta, appended to the returned content
 *   - `choices[0].delta.reasoning_content` -> onReasoningDelta, appended to the returned reasoning
 *   - `[DONE]`                            -> the turn ended cleanly
 *   - `{"dibbler_discard":true}`         -> onDiscard; provisional content is cleared, reasoning
 *                                            is kept (a discarded round's thoughts are still thoughts)
 *   - `{"dibbler_error":true,...}`       -> returns {aborted, error} immediately
 *
 * A response that isn't `text/event-stream` is the server's plain-JSON fallback for a provider that
 * could not stream: its completion content is delivered through onDelta once, so the caller's
 * rendering path does not need a second shape.
 *
 * @api-declaration
 * consumeChatCompletionStream(res, callbacks?) — consumes an already-successful fetch Response.
 *   Returns the final {content, reasoning, aborted, error?}; it never throws for an aborted turn
 *   (aborted is true, error is the server's message) and leaves HTTP status handling to client.ts.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads the response stream; invokes caller callbacks)
 *     state_ownership: []
 *     external_io:     [inbound HTTP response body]
 */

import type { ChatCompletionResponse } from './types';

export interface ChatStreamCallbacks {
  /** A standard chunk's `choices[0].delta.content`. */
  onDelta?: (delta: string) => void;
  /** A standard chunk's `choices[0].delta.reasoning_content`. */
  onReasoningDelta?: (delta: string) => void;
  /** A `dibbler_discard` frame: the text shown so far was provisional and must be cleared. */
  onDiscard?: () => void;
}

export interface ChatStreamResult {
  /** Everything streamed as visible content, after discards. */
  content: string;
  /** Everything streamed as reasoning. Never cleared by a discard. */
  reasoning: string;
  /** True when the turn ended because the user stopped it (or the client dropped). */
  aborted: boolean;
  /** Set only for a `dibbler_error` frame that represents a genuine turn failure. */
  error?: string;
}

export async function consumeChatCompletionStream(
  res: Response,
  callbacks: ChatStreamCallbacks = {},
): Promise<ChatStreamResult> {
  // Mirror of the server's provider fallback: a response that never committed to SSE headers is a
  // normal JSON completion, not an empty turn.
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    return readJsonCompletion(res, callbacks);
  }
  return readSseCompletion(res, callbacks);
}

async function readJsonCompletion(res: Response, callbacks: ChatStreamCallbacks): Promise<ChatStreamResult> {
  const body = (await res.json()) as ChatCompletionResponse;
  const content = body.choices?.[0]?.message?.content ?? '';
  if (content) callbacks.onDelta?.(content);
  return { content, reasoning: '', aborted: false };
}

async function readSseCompletion(res: Response, callbacks: ChatStreamCallbacks): Promise<ChatStreamResult> {
  let content = '';
  let reasoning = '';
  let aborted = false;
  let error: string | undefined;

  if (!res.body) return { content, reasoning, aborted };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];
  // Set by [DONE] or a dibbler_error frame — the loop stops reading and the reader is cancelled
  // below so a provider connection is never left half-drained.
  let finished = false;

  /** Consumes one fully-joined SSE event. Returns false when the stream must stop. */
  const dispatch = (raw: string): boolean => {
    const payload = raw.trim();
    if (payload === '') return true;
    if (payload === '[DONE]') {
      finished = true;
      return false;
    }

    let frame: unknown;
    try {
      frame = JSON.parse(payload);
    } catch {
      // One malformed frame is not worth killing a whole reply over; a genuinely broken turn ends
      // with dibbler_error, which is a well-formed frame.
      return true;
    }
    if (!frame || typeof frame !== 'object') return true;
    const obj = frame as Record<string, unknown>;

    if (obj.dibbler_discard === true) {
      // Only visible text is provisional. Reasoning is what the model thought, not a draft answer.
      content = '';
      callbacks.onDiscard?.();
      return true;
    }

    if (obj.dibbler_error === true) {
      aborted = obj.aborted === true;
      error = typeof obj.message === 'string' ? obj.message : 'turn failed';
      finished = true;
      return false;
    }

    const choices = obj.choices;
    if (!Array.isArray(choices) || choices.length === 0) return true;
    const choice = choices[0] as Record<string, unknown> | null;
    const delta = choice?.delta;
    if (!delta || typeof delta !== 'object') return true;
    const fields = delta as Record<string, unknown>;

    if (typeof fields.content === 'string' && fields.content.length > 0) {
      content += fields.content;
      callbacks.onDelta?.(fields.content);
    }
    if (typeof fields.reasoning_content === 'string' && fields.reasoning_content.length > 0) {
      reasoning += fields.reasoning_content;
      callbacks.onReasoningDelta?.(fields.reasoning_content);
    }
    // finish_reason, role, and any provider-specific delta field are deliberately ignored.
    return true;
  };

  /** Consumes one SSE line. Returns false when the event it completed ended the stream. */
  const consumeLine = (line: string): boolean => {
    // A CRLF stream hands us a trailing CR on every line; a lone CR is not a separator here.
    if (line.endsWith('\r')) line = line.slice(0, -1);

    if (line === '') {
      if (dataLines.length === 0) return true;
      const event = dataLines.join('\n');
      dataLines = [];
      return dispatch(event);
    }
    // A comment line, including the keep-alive comments proxies like to inject.
    if (line.startsWith(':')) return true;

    // SSE fields are `name: value` with one optional leading space in the value; only `data` is
    // meaningful to a chat completion, and a field-less line is ignored rather than misread.
    const colon = line.indexOf(':');
    if (colon === -1) return true;
    const field = line.slice(0, colon);
    if (field !== 'data') return true;
    let value = line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    dataLines.push(value);
    return true;
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) {
        // Flush whatever bytes the decoder buffered, then treat a final event without its trailing
        // blank line as complete rather than silently dropping the last delta.
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!consumeLine(line)) break;
        newline = buffer.indexOf('\n');
      }
    }

    if (!finished) {
      if (buffer.length > 0) consumeLine(buffer);
      if (!finished && dataLines.length > 0) {
        const event = dataLines.join('\n');
        dataLines = [];
        dispatch(event);
      }
    }
  } finally {
    // Always release the connection, including after [DONE] (the server may close it, but cancelling
    // is the only thing that also covers a stopped/dropped provider).
    try {
      await reader.cancel();
    } catch {
      // Already closed — nothing left to release.
    }
  }

  return { content, reasoning, aborted, ...(error !== undefined ? { error } : {}) };
}
