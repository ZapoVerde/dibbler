// Proves the per-connection ReasoningHistory policy at the wire boundary. The policy is the one
// decision that turns stored assistant reasoning into `reasoning_content` on a later request:
//
//   enabled          every prior assistant reply replays its reasoning;
//   tool-call-turns  only replies whose own turn called a tool replay theirs (the default);
//   disabled         none replays.
//
// It deliberately does not touch the within-turn tool-call round: that reasoning is a provider
// contract (DeepSeek/xAI reject the follow-up without it), so every policy must still emit it.
// buildRequestBody is pure, so this needs no mocked fetch and no database.

import { buildRequestBody } from '../dist/io/llm/openaiCompatibleWire.js';
import { renderRecentHistory } from '../dist/server/chatContext.js';
import { storedMessageToLlmMessage } from '../dist/server/chatTurnMessages.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const defaults = (reasoningHistory) => ({
  model: 'test-model',
  maxTokens: 64,
  ...(reasoningHistory === undefined ? {} : { reasoningHistory }),
});

/** A transcript in the shape a later turn rebuilds: user, assistant reply, new user message. */
function history(usedTools, reasoning = 'why the assistant answered that way') {
  return [
    { role: 'system', content: 'be useful' },
    { role: 'user', content: 'first question' },
    {
      role: 'assistant',
      content: 'first answer',
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(usedTools ? { usedTools: true } : {}),
    },
    { role: 'user', content: 'follow-up' },
  ];
}

const assistantOf = (body) => body.messages.find((message) => message.role === 'assistant');

// --- enabled: every prior assistant reply ---
{
  const withTool = buildRequestBody(defaults('enabled'), history(true), []);
  const withoutTool = buildRequestBody(defaults('enabled'), history(false), []);
  assert(
    assistantOf(withTool).reasoning_content === 'why the assistant answered that way',
    "enabled: a tool-turn reply replays its reasoning",
  );
  assert(
    assistantOf(withoutTool).reasoning_content === 'why the assistant answered that way',
    'enabled: a plain reply replays its reasoning too',
  );
}

// --- tool-call-turns: only replies whose turn called a tool ---
{
  const withTool = buildRequestBody(defaults('tool-call-turns'), history(true), []);
  const withoutTool = buildRequestBody(defaults('tool-call-turns'), history(false), []);
  assert(
    assistantOf(withTool).reasoning_content === 'why the assistant answered that way',
    'tool-call-turns: a tool-turn reply replays its reasoning',
  );
  assert(
    assistantOf(withoutTool).reasoning_content === undefined,
    'tool-call-turns: a plain reply does not replay its reasoning',
  );
  assert(
    !('reasoning_content' in assistantOf(withoutTool)),
    'tool-call-turns: the field is omitted entirely, not sent as undefined/null',
  );
}

// --- disabled: none ---
{
  const withTool = buildRequestBody(defaults('disabled'), history(true), []);
  const withoutTool = buildRequestBody(defaults('disabled'), history(false), []);
  assert(
    assistantOf(withTool).reasoning_content === undefined && assistantOf(withoutTool).reasoning_content === undefined,
    'disabled: neither a tool-turn nor a plain reply replays reasoning',
  );
}

// --- absent policy behaves like the default ---
{
  const body = buildRequestBody(defaults(undefined), history(false), []);
  assert(assistantOf(body).reasoning_content === undefined, 'an unset policy defaults to tool-call-turns');
}

// --- a reply with no stored reasoning never gains an empty field ---
{
  const withoutReasoning = history(true).map((message) => {
    if (message.role !== 'assistant') return message;
    const { reasoning, ...rest } = message;
    return rest;
  });
  const body = buildRequestBody(defaults('enabled'), withoutReasoning, []);
  assert(
    !('reasoning_content' in assistantOf(body)),
    'a reply with no stored reasoning sends no reasoning_content field',
  );
}

// --- within-turn tool-call rounds replay under every policy ---
{
  const round = [
    { role: 'user', content: 'use the tool' },
    {
      role: 'assistant',
      content: '',
      reasoning: 'the tool can answer this',
      toolCalls: [{ id: 'call_1', name: 'echo_tool', arguments: { text: 'hi' } }],
    },
    { role: 'tool', toolCallId: 'call_1', content: '{"echoed":"hi"}' },
  ];
  for (const policy of ['enabled', 'tool-call-turns', 'disabled']) {
    const body = buildRequestBody(defaults(policy), round, []);
    assert(
      assistantOf(body).reasoning_content === 'the tool can answer this',
      `within-turn: ${policy} still replays the tool-call round's own reasoning`,
    );
  }
}

// --- the stored row -> model message mapping carries the policy's inputs ---
{
  const assistant = storedMessageToLlmMessage({
    messageId: 'm1', role: 'assistant', content: 'answer', reasoning: 'thought', usedTools: true,
    thumbnails: [], createdAt: '2026-01-01T00:00:00Z',
  });
  assert(
    assistant.reasoning === 'thought' && assistant.usedTools === true,
    'a stored assistant row carries its reasoning and its tool-turn marker into the model call',
  );
  const plain = storedMessageToLlmMessage({
    messageId: 'm2', role: 'assistant', content: 'answer', reasoning: 'thought',
    thumbnails: [], createdAt: '2026-01-01T00:00:00Z',
  });
  assert(plain.usedTools === undefined, 'a plain reply is mapped without a tool marker');
  const user = storedMessageToLlmMessage({
    messageId: 'm3', role: 'user', content: 'question', thumbnails: [], createdAt: '2026-01-01T00:00:00Z',
  });
  assert(
    user.reasoning === undefined && user.usedTools === undefined,
    'a user row never carries reasoning or a tool marker',
  );
}

// --- a prompt stack's rendered recent_history follows the same policy ---
{
  const transcript = [
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: 'first answer', reasoning: 'tool-turn thought', usedTools: true },
    { role: 'user', content: 'second question' },
    { role: 'assistant', content: 'second answer', reasoning: 'plain thought' },
  ];
  const enabled = renderRecentHistory(transcript, 'enabled');
  assert(
    enabled.includes('Assistant reasoning: tool-turn thought') && enabled.includes('Assistant reasoning: plain thought'),
    'recent_history enabled: both replies render their reasoning',
  );
  const middle = renderRecentHistory(transcript, 'tool-call-turns');
  assert(
    middle.includes('Assistant reasoning: tool-turn thought') && !middle.includes('Assistant reasoning: plain thought'),
    'recent_history tool-call-turns: only the tool-turn reply renders its reasoning',
  );
  const disabled = renderRecentHistory(transcript, 'disabled');
  assert(
    !disabled.includes('Assistant reasoning:'),
    'recent_history disabled: no reasoning is rendered',
  );
  assert(
    disabled.includes('Assistant: first answer') && disabled.includes('Assistant: second answer'),
    'recent_history still renders the visible content under every policy',
  );
  assert(
    !renderRecentHistory(transcript).includes('Assistant reasoning:'),
    'recent_history with no policy supplied stays off',
  );
}

// --- the policy never alters visible content ---
{
  const body = buildRequestBody(defaults('enabled'), history(true), []);
  assert(assistantOf(body).content === 'first answer', 'the policy leaves the reply content untouched');
}

if (process.exitCode) {
  console.error('\nreasoning history verification FAILED');
  process.exit(1);
}
console.log('\nreasoning history verification passed');
