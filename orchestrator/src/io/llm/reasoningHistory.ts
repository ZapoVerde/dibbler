/**
 * @file orchestrator/src/io/llm/reasoningHistory.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — the one ReasoningHistory decision every surface shares
 * @description
 * A stored assistant reply's reasoning is replayed under one policy, whether it travels as a
 * provider-native field on the wire (openaiCompatibleWire.ts) or as text inside a prompt stack's
 * rendered recent_history block (server/chatContext.ts). Keeping the decision here means the two
 * renderers cannot drift: 'enabled' carries every reply, 'tool-call-turns' carries only replies
 * whose own turn called a tool, and 'disabled' carries none.
 *
 * A tool-call round is not history. It always replays, because the provider is continuing the same
 * turn and DeepSeek/xAI reject the follow-up without it — a wire requirement no setting overrides.
 *
 * @api-declaration
 *   replaysHistoryReasoning(message, policy) — true when this message's reasoning is carried into a
 *   later request (or rendered into a text transcript).
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmMessage, ReasoningHistory } from './types.js';

export function replaysHistoryReasoning(
  message: Pick<LlmMessage, 'toolCalls' | 'usedTools'>,
  policy: ReasoningHistory,
): boolean {
  if (message.toolCalls && message.toolCalls.length > 0) return true;
  if (policy === 'enabled') return true;
  if (policy === 'tool-call-turns') return message.usedTools === true;
  return false;
}
