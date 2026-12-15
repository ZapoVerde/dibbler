/**
 * @file orchestrator/src/io/llm/sse.ts
 * @stamp 2026-10-21
 * @architectural-role Pure Function — turns a byte stream carrying Server-Sent Events into one
 * data payload string per event, with no knowledge of any provider's payload shape
 * @description
 * Both streaming adapters (openaiCompatibleStream.ts, anthropicStream.ts) read the same wire
 * framing and differ only in what the JSON inside each frame means. This file owns the framing
 * so neither adapter re-implements it: split on newlines, accumulate `data:` lines until a blank
 * line dispatches the event, skip `:` comments and the `event:`/`id:`/`retry:` fields the
 * adapters don't need (Anthropic repeats its event type inside the JSON body too, so ignoring
 * the SSE-level field loses nothing), and strip the trailing `\r` that CRLF senders leave behind.
 * Multi-line `data:` is joined with `\n`, per the SSE spec.
 *
 * Deliberately not a general EventSource: no reconnection, no last-event-id, no event-name
 * dispatch, because a chat completion stream is a single request whose interruption is an error,
 * not something to silently resume. It also never interprets or parses the payload — a malformed
 * JSON frame is the adapter's error to raise, with the provider's name on it.
 *
 * @api-declaration
 * parseSseData(body) — async generator yielding each event's data payload as a string; if the
 *   consumer stops before the body ends (`[DONE]`, or an abort that rejected the body read), the
 *   body is cancelled and the reader released in a finally that cannot mask the original error
 *
 * @contract
 *   assertions:
 *     purity:          pure (reads a caller-supplied stream, no global IO)
 *     state_ownership: [its own read buffer for the duration of one stream]
 *     external_io:     []
 */

const DATA_PREFIX = 'data:';

export async function* parseSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  /** Consume one complete line (no newline). Returns a payload when the line closes an event. */
  const handleLine = (line: string): string | undefined => {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (trimmed === '') {
      if (dataLines.length === 0) return undefined;
      const payload = dataLines.join('\n');
      dataLines = [];
      return payload;
    }
    if (trimmed.startsWith(':')) return undefined; // comment / keep-alive
    if (!trimmed.startsWith(DATA_PREFIX)) return undefined; // event:, id:, retry: — not needed here
    const value = trimmed.slice(DATA_PREFIX.length);
    dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    return undefined;
  };

  let drained = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      if (done) {
        buffer += decoder.decode();
        drained = true;
      }

      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const payload = handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (payload !== undefined) yield payload;
        newline = buffer.indexOf('\n');
      }

      if (done) break;
    }
    // A final line with no trailing newline still counts; many providers end with `data: [DONE]`
    // and close the body without a blank line after it.
    if (buffer.length > 0) {
      const payload = handleLine(buffer);
      if (payload !== undefined) yield payload;
    }
    if (dataLines.length > 0) yield dataLines.join('\n');
  } finally {
    // The consumer stopped before the body ended (it saw `[DONE]`, or an abort rejected the
    // read): cancel the body so the HTTP connection isn't left open. Cancel is allowed to fail —
    // on an aborted stream it rejects with the same AbortError — and that failure must never
    // replace the error already propagating. The lock is released only after cleanup.
    if (!drained) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
