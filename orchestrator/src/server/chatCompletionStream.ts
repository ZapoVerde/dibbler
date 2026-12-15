/**
 * @file orchestrator/src/server/chatCompletionStream.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — writes one chat completion to an HTTP response as Server-Sent
 * Events
 * @description
 * The streaming transport behind POST /v1/chat/completions, split out of httpServer.ts so that
 * file keeps a single job (routing + turn sequencing) and so the SSE wire shape exists in exactly
 * one place, per principles.md §8/§10. The agentic loop (orchestrator/loop.ts) hands this module
 * text, reasoning, discards and outcomes; it decides nothing about what any of it means — every
 * frame is derived directly from one call.
 *
 * Two extensions ride alongside the standard OpenAI chunk shape, and both are deliberately
 * *whole* frames rather than a choices wrapper: they are Dibbler's own control signals, not
 * model output, and a client that doesn't understand them can ignore the frame wholesale instead
 * of having to inspect a delta it thought was text.
 *   - `{"dibbler_discard":true}` — the round that just streamed ended in tool calls, so whatever
 *     text was shown for it was provisional and must be cleared (orchestrator/streamingTurn.ts's
 *     onDiscard). Reasoning is never discarded: it is what the model thought, not a draft answer.
 *   - `{"dibbler_error":true,"aborted":bool,"message":string}` — the turn failed after headers
 *     were sent, so there is no JSON status code left to say so. `aborted` distinguishes a user
 *     Stop / dropped client from a genuine provider failure.
 *
 * A response that never received a delta is still written when the turn ends (finish/error call
 * begin() first), so an SSE client always gets the role chunk it expects, and `started` is exposed
 * so the caller can still answer with a plain JSON status *before* any header is committed — the
 * two paths are mutually exclusive and the caller is what chooses.
 *
 * Every write is a no-op once the client is gone (`res.destroyed` / `res.writableEnded`): a user
 * who hits Stop and closes the tab must not be able to turn an aborted turn into a crashed request.
 *
 * @api-declaration
 * createChatCompletionStream({ res, model, id? }) — returns the writer for this one response. The
 *   caller owns the response's lifetime; the writer only ever writes frames and, on finish/error,
 *   ends it. `id` defaults to a fresh chatcmpl-<uuid> and is reused by every frame of the stream.
 *   ChatCompletionStream:
 *     .started        true once the SSE headers + role chunk have actually been written
 *     .begin()        write headers and the role chunk (idempotent; a no-op once started/closed)
 *     .text(delta)    a standard chunk carrying { content: delta }
 *     .reasoning(d)   a standard chunk carrying { reasoning_content: d } — never mixed with text
 *     .discard()      the provisional-text-cleared control frame (no choices wrapper)
 *     .error(info)    the error control frame, then [DONE], then end
 *     .finish()       the finish_reason:'stop' chunk, then [DONE], then end
 *
 * @contract
 *   assertions:
 *     purity:          impure (writes the outbound HTTP response)
 *     state_ownership: [whether headers were sent, and the completion id, for one response]
 *     external_io:     [outbound HTTP response]
 */

import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { buildChatCompletionChunk } from './openai.js';

export interface ChatCompletionStreamOptions {
  res: ServerResponse;
  /** The model label every frame echoes — the request's own pick, or the resolved default. */
  model: string;
  /** Injectable only so a caller (or a verifier) can pin the id; a fresh one otherwise. */
  id?: string;
}

export interface ChatCompletionStreamError {
  /** True for a Stop button / a dropped client, false for a genuine turn failure. */
  aborted: boolean;
  message: string;
}

export interface ChatCompletionStream {
  readonly started: boolean;
  begin(): void;
  text(delta: string): void;
  reasoning(delta: string): void;
  discard(): void;
  error(info: ChatCompletionStreamError): void;
  finish(): void;
}

export function createChatCompletionStream({
  res,
  model,
  id = `chatcmpl-${randomUUID()}`,
}: ChatCompletionStreamOptions): ChatCompletionStream {
  // The two facts this module owns for the life of one response: has any header gone out (so the
  // caller knows whether a JSON status is still possible), and the id every chunk must share.
  let started = false;

  const isClosed = (): boolean => res.destroyed || res.writableEnded;

  const writeData = (data: string): void => {
    if (isClosed()) return;
    res.write(`data: ${data}\n\n`);
  };

  const begin = (): void => {
    if (started || isClosed()) return;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      // Traefik/nginx buffer a proxied response by default, which would hold every delta until
      // the turn ended and quietly defeat the whole point of streaming.
      'x-accel-buffering': 'no',
    });
    started = true;
    writeData(JSON.stringify(buildChatCompletionChunk(model, id, { role: 'assistant' }, null)));
  };

  const end = (): void => {
    if (isClosed()) return;
    res.end();
  };

  const done = (): void => writeData('[DONE]');

  return {
    get started() {
      return started;
    },

    begin,

    text(delta: string) {
      begin();
      writeData(JSON.stringify(buildChatCompletionChunk(model, id, { content: delta }, null)));
    },

    reasoning(delta: string) {
      begin();
      writeData(JSON.stringify(buildChatCompletionChunk(model, id, { reasoning_content: delta }, null)));
    },

    discard() {
      begin();
      writeData(JSON.stringify({ dibbler_discard: true }));
    },

    error(info: ChatCompletionStreamError) {
      begin();
      writeData(JSON.stringify({ dibbler_error: true, aborted: info.aborted, message: info.message }));
      done();
      end();
    },

    finish() {
      begin();
      writeData(JSON.stringify(buildChatCompletionChunk(model, id, {}, 'stop')));
      done();
      end();
    },
  };
}
