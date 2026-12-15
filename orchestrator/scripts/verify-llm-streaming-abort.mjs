// Proves abort behavior for the streaming path, which needs a different mock shape than
// verify-llm-streaming.mjs: a fetch that rejects when the signal aborts (before headers), and a
// Response whose body emits one valid SSE frame and then waits (mid-stream abort). Also proves a
// stream consumer that stops at [DONE] cancels the body instead of leaving the connection open.
// No network is touched; the adapter and SSE parser run for real.

import { createOpenAiCompatibleLlmProvider } from '../dist/io/llm/openaiCompatible.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const encoder = new TextEncoder();
const realFetch = globalThis.fetch;

function makeLlm() {
  return createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
}

// --- Abort before headers: rejects with AbortError and is not retried ---
{
  let calls = 0;
  globalThis.fetch = (_url, init) => {
    calls++;
    return new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (init.signal?.aborted) abort();
      else init.signal?.addEventListener('abort', abort, { once: true });
    });
  };

  const controller = new AbortController();
  const pending = makeLlm().completeStream([{ role: 'user', content: 'go' }], [], () => {}, { signal: controller.signal });
  controller.abort();
  try {
    await pending;
    assert(false, 'completeStream rejects when the caller aborts');
  } catch (err) {
    assert(err?.name === 'AbortError', 'completeStream rejects with the AbortError, not a provider error');
  }
  assert(calls === 1, 'an aborted stream call is fetched exactly once — never retried');
}

// --- Abort mid-stream: the first delta arrives, then the body errors with AbortError ---
{
  let calls = 0;
  let streamController;
  globalThis.fetch = () => {
    calls++;
    const body = new ReadableStream({
      start(controller) {
        streamController = controller;
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
        // Deliberately no close(): the stream waits for the abort below.
      },
    });
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  };

  const controller = new AbortController();
  const text = [];
  const pending = makeLlm().completeStream(
    [{ role: 'user', content: 'go' }],
    [],
    (delta) => {
      text.push(delta);
      controller.abort();
      streamController.error(new DOMException('The operation was aborted.', 'AbortError'));
    },
    { signal: controller.signal },
  );
  try {
    await pending;
    assert(false, 'a mid-stream abort rejects completeStream');
  } catch (err) {
    assert(err?.name === 'AbortError', 'a mid-stream abort rejects with the AbortError from the body');
  }
  assert(text.length === 1 && text[0] === 'partial', 'the delta delivered before the abort arrives exactly once');
  assert(calls === 1, 'the mid-stream abort is not retried');
}

// --- Stopping at [DONE] cancels the body rather than leaving the connection open ---
{
  let cancelled = false;
  globalThis.fetch = () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n'));
        // Again no close(): if the parser does not cancel, this response body stays open.
      },
      cancel() {
        cancelled = true;
      },
    });
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  };

  const turn = await makeLlm().completeStream([{ role: 'user', content: 'go' }], [], () => {});
  assert(turn.message.content === 'done', 'a [DONE]-terminated stream still returns its assembled turn');
  assert(cancelled === true, 'stopping at [DONE] cancels the response body instead of leaving it open');
}

globalThis.fetch = realFetch;

if (process.exitCode) {
  console.error('\nLLM streaming abort verification FAILED');
  process.exit(1);
}
console.log('\nLLM streaming abort verification passed');
