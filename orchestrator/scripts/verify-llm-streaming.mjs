// Proves the streaming path of both real LlmProvider adapters — ordered text deltas, reasoning
// kept on its own channel, tool calls assembled from fragmented JSON, usage parsed — plus
// non-streaming reasoning extraction and abort behavior. global fetch is mocked with a real
// Response wrapping a ReadableStream of SSE bytes, so no network is touched; the adapters run for
// real, unmodified. loop.ts is not involved: this is Block 1 (the LLM layer) only.

import { createAnthropicLlmProvider } from '../dist/io/llm/anthropic.js';
import { createOpenAiCompatibleLlmProvider } from '../dist/io/llm/openaiCompatible.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const encoder = new TextEncoder();

/** A real Response whose body really is a byte stream, enqueued in the order a vendor would. */
function sseResponse(chunks) {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function withMockedFetch(responder, fn) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined });
    return responder(requests.length - 1, init);
  };
  try {
    await fn(requests);
  } finally {
    globalThis.fetch = original;
  }
}

const tools = [
  { name: 'echo_tool', description: 'echoes input', parameters: { type: 'object', properties: {} } },
  { name: 'second_tool', description: 'second', parameters: { type: 'object', properties: {} } },
  { name: 'no_args_tool', description: 'takes no arguments', parameters: { type: 'object', properties: {} } },
];

// --- OpenAI-compatible streaming: text, reasoning, two fragmented tool calls, usage ---
const openAiChunks = [
  'data: {"choices":[{"delta":{"reasoning_content":"Let me "}}]}\r\n\r\n',
  ': keep-alive comment\r\n\r\n',
  'data: {"choices":[{"delta":{"reasoning_content":"think."}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"content":"Hel"}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"content":"lo"}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"echo_tool","arguments":"{\\"text\\":"}}]}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"second_tool","arguments":"{\\"n\\":2}"}}]}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"hi\\"}"}}]}}]}\r\n\r\n',
  // A call with no argument fragments at all: a no-argument tool, not malformed JSON.
  'data: {"choices":[{"delta":{"tool_calls":[{"index":2,"id":"call_c","type":"function","function":{"name":"no_args_tool"}}]}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\r\n\r\n',
  'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":22,"total_tokens":33,"prompt_tokens_details":{"cached_tokens":6},"completion_tokens_details":{"reasoning_tokens":8}}}\r\n\r\n',
  'data: [DONE]\r\n\r\n',
];

await withMockedFetch(
  () => sseResponse(openAiChunks),
  async (requests) => {
    const llm = createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
    assert(typeof llm.completeStream === 'function', 'OpenAI-compatible: completeStream is implemented');
    const text = [], reasoning = [];
    const turn = await llm.completeStream(
      [{ role: 'user', content: 'go' }],
      tools,
      (d) => text.push(d),
      { temperature: 0.3 },
      (d) => reasoning.push(d),
    );

    const body = requests[0].body;
    assert(body.stream === true, 'OpenAI-compatible: the request sends stream: true');
    assert(body.stream_options?.include_usage === true, 'OpenAI-compatible: stream_options.include_usage is sent so usage arrives');
    assert(body.tools?.length === 3, 'OpenAI-compatible: completeStream works with a non-empty tools array');
    assert(body.temperature === 0.3, 'OpenAI-compatible: sampling options are forwarded through the stream path');

    assert(deepEqual(text, ['Hel', 'lo']), 'OpenAI-compatible: text deltas arrive in order, chunk by chunk');
    assert(deepEqual(reasoning, ['Let me ', 'think.']), 'OpenAI-compatible: reasoning deltas arrive on their own channel');
    assert(turn.message.content === 'Hello', 'OpenAI-compatible: the final LlmTurn content joins the text deltas');
    assert(turn.reasoning === 'Let me think.', 'OpenAI-compatible: the final LlmTurn carries the joined reasoning');
    assert(turn.message.reasoning === 'Let me think.', 'OpenAI-compatible: reasoning is on the turn message for the in-turn tool replay');

    assert(turn.toolCalls.length === 3, 'OpenAI-compatible: distinct tool calls are assembled, not merged by index');
    assert(
      turn.toolCalls[0].id === 'call_a' && turn.toolCalls[0].name === 'echo_tool' && deepEqual(turn.toolCalls[0].arguments, { text: 'hi' }),
      'OpenAI-compatible: the first call has its id/name and JSON parsed from fragments spanning chunks',
    );
    assert(
      turn.toolCalls[1].id === 'call_b' && turn.toolCalls[1].name === 'second_tool' && deepEqual(turn.toolCalls[1].arguments, { n: 2 }),
      'OpenAI-compatible: the second call is assembled independently of the first',
    );
    assert(
      turn.toolCalls[2].id === 'call_c' && turn.toolCalls[2].name === 'no_args_tool' && deepEqual(turn.toolCalls[2].arguments, {}),
      'OpenAI-compatible: a call with no argument fragments becomes {} rather than a parse error',
    );
    assert(
      turn.usage?.promptTokens === 11 && turn.usage?.completionTokens === 22 && turn.usage?.totalTokens === 33,
      'OpenAI-compatible: usage is parsed from the final usage-only chunk',
    );
    assert(
      turn.usage?.cachedInputTokens === 6 && turn.usage?.reasoningTokens === 8,
      'OpenAI-compatible: the streaming usage chunk keeps cache and reasoning details',
    );
  },
);

// --- OpenAI-compatible fallback: a server that ignores stream:true and answers with JSON ---
await withMockedFetch(
  () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: 'full reply',
              reasoning_content: 'fallback reasoning',
              tool_calls: [{ id: 'call_j', type: 'function', function: { name: 'echo_tool', arguments: '{"text":"json"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  async (requests) => {
    const llm = createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
    const text = [], reasoning = [];
    const turn = await llm.completeStream([{ role: 'user', content: 'go' }], tools, (d) => text.push(d), {}, (d) => reasoning.push(d));
    assert(requests[0].body.stream === true, 'OpenAI-compatible fallback: the request still asked for streaming');
    assert(deepEqual(text, ['full reply']), 'OpenAI-compatible fallback: non-SSE JSON content is delivered as exactly one onDelta');
    assert(deepEqual(reasoning, ['fallback reasoning']), 'OpenAI-compatible fallback: reasoning is delivered as exactly one onReasoningDelta');
    assert(
      turn.message.content === 'full reply' && deepEqual(turn.toolCalls[0].arguments, { text: 'json' }) && turn.usage?.totalTokens === 7,
      'OpenAI-compatible fallback: the LlmTurn content/toolCalls/usage match the streaming path',
    );
  },
);

// --- Anthropic streaming: text, thinking, tool input fragments, usage from two events ---
const anthropicChunks = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1,"cache_read_input_tokens":40,"cache_creation_input_tokens":3}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Considering..."}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"SIG-SECRET"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Chec"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"king."}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"echo_tool","input":{}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"te"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"xt\\":\\"hey\\"}"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":34}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

await withMockedFetch(
  () => sseResponse(anthropicChunks),
  async (requests) => {
    const llm = createAnthropicLlmProvider({ apiKey: 'k', model: 'm' });
    assert(typeof llm.completeStream === 'function', 'Anthropic: completeStream is implemented');
    const text = [], reasoning = [];
    const turn = await llm.completeStream(
      [{ role: 'user', content: 'go' }],
      tools,
      (d) => text.push(d),
      {},
      (d) => reasoning.push(d),
    );

    const body = requests[0].body;
    assert(body.stream === true, 'Anthropic: the request sends stream: true');
    assert(requests[0].init.headers.accept === 'text/event-stream', 'Anthropic: the request asks for text/event-stream');

    assert(deepEqual(text, ['Chec', 'king.']), 'Anthropic: text_delta content is relayed in order');
    assert(deepEqual(reasoning, ['Considering...']), 'Anthropic: thinking_delta content is relayed as reasoning');
    assert(!reasoning.join('').includes('SIG-SECRET'), 'Anthropic: signature_delta is dropped, not leaked into reasoning');
    assert(turn.message.content === 'Checking.', 'Anthropic: the final LlmTurn content joins the text deltas');
    assert(turn.reasoning === 'Considering...', 'Anthropic: the final LlmTurn carries the thinking text');
    assert(
      turn.toolCalls.length === 1 &&
        turn.toolCalls[0].id === 'toolu_1' &&
        turn.toolCalls[0].name === 'echo_tool' &&
        deepEqual(turn.toolCalls[0].arguments, { text: 'hey' }),
      'Anthropic: tool_use input is assembled from input_json_delta fragments and parsed',
    );
    assert(
      turn.usage?.promptTokens === 55 && turn.usage?.completionTokens === 34 && turn.usage?.totalTokens === 89,
      'Anthropic: usage comes from message_start input/cache plus message_delta output tokens',
    );
    assert(
      turn.usage?.cachedInputTokens === 40 && turn.usage?.cacheWriteTokens === 3,
      'Anthropic: streaming cache read/write are split out, not lost',
    );
  },
);

// --- Anthropic fallback: a server that ignores stream:true and answers with JSON ---
await withMockedFetch(
  () =>
    new Response(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'fallback thinking' },
          { type: 'text', text: 'full reply' },
          { type: 'tool_use', id: 'toolu_j', name: 'echo_tool', input: { text: 'json' } },
        ],
        usage: { input_tokens: 5, output_tokens: 6 },
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  async () => {
    const llm = createAnthropicLlmProvider({ apiKey: 'k', model: 'm' });
    const text = [], reasoning = [];
    const turn = await llm.completeStream([{ role: 'user', content: 'go' }], tools, (d) => text.push(d), {}, (d) => reasoning.push(d));
    assert(deepEqual(text, ['full reply']), 'Anthropic fallback: non-SSE JSON content is delivered as exactly one onDelta');
    assert(deepEqual(reasoning, ['fallback thinking']), 'Anthropic fallback: thinking is delivered as exactly one onReasoningDelta');
    assert(
      turn.message.content === 'full reply' && deepEqual(turn.toolCalls[0].arguments, { text: 'json' }) && turn.usage?.totalTokens === 11,
      'Anthropic fallback: the LlmTurn content/toolCalls/usage match the streaming path',
    );
  },
);

// --- Non-streaming reasoning ---
await withMockedFetch(
  () => new Response(JSON.stringify({ choices: [{ message: { content: 'answer', reasoning_content: '  deep thought  ' } }] })),
  async () => {
    const llm = createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
    const turn = await llm.complete([{ role: 'user', content: 'q' }], []);
    assert(turn.reasoning === 'deep thought', 'OpenAI-compatible: reasoning_content is trimmed onto LlmTurn.reasoning');
    assert(turn.message.content === 'answer' && !turn.message.content.includes('deep thought'), 'OpenAI-compatible: reasoning never enters reply content');
  },
);

await withMockedFetch(
  () => new Response(JSON.stringify({ choices: [{ message: { content: 'answer', reasoning: 'openrouter thought' } }] })),
  async () => {
    const llm = createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
    const turn = await llm.complete([{ role: 'user', content: 'q' }], []);
    assert(turn.reasoning === 'openrouter thought', 'OpenAI-compatible: OpenRouter-style reasoning is read too');
  },
);

await withMockedFetch(
  () =>
    new Response(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'pondering', signature: 'SIG' },
          { type: 'text', text: 'hi' },
        ],
      }),
    ),
  async () => {
    const llm = createAnthropicLlmProvider({ apiKey: 'k', model: 'm' });
    const turn = await llm.complete([{ role: 'user', content: 'q' }], []);
    assert(turn.reasoning === 'pondering', 'Anthropic: thinking blocks are joined onto LlmTurn.reasoning');
    assert(turn.message.content === 'hi', 'Anthropic: thinking blocks stay out of reply content');
  },
);

await withMockedFetch(
  () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })),
  async (requests) => {
    const llm = createOpenAiCompatibleLlmProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://example.invalid/v1' });
    await llm.complete(
      [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: '', reasoning: 'why I called it', toolCalls: [{ id: 'c1', name: 'echo_tool', arguments: { text: 'x' } }] },
        { role: 'tool', content: 'result', toolCallId: 'c1' },
        { role: 'assistant', content: 'earlier reply', reasoning: 'old reasoning' },
        { role: 'user', content: 'again' },
      ],
      [],
    );
    const replayed = requests[0].body.messages;
    const toolRound = replayed.find((m) => m.role === 'assistant' && m.tool_calls);
    const ordinary = replayed.find((m) => m.role === 'assistant' && !m.tool_calls);
    assert(toolRound?.reasoning_content === 'why I called it', 'OpenAI-compatible: reasoning is replayed on an assistant tool-call message');
    assert(ordinary && !('reasoning_content' in ordinary), 'OpenAI-compatible: ordinary assistant messages never replay reasoning');
  },
);

// --- Abort coverage lives in verify-llm-streaming-abort.mjs: different mock shape, own budget ---

if (process.exitCode) {
  console.error('\nLLM streaming verification FAILED');
  process.exit(1);
}
console.log('\nLLM streaming verification passed');
