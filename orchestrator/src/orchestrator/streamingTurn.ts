/**
 * @file orchestrator/src/orchestrator/streamingTurn.ts
 * @stamp 2026-10-21
 * @architectural-role Orchestrator — one LLM round of a turn, choosing live streaming when both
 * the caller and the provider offer it and degrading to a single delivery otherwise
 * @description
 * Splits the streaming transport out of loop.ts so the turn loop stays under its 300-line budget
 * (principles.md §10) and so the one place that decides "stream or not" is separate from the
 * one place that decides "what tool runs next." loop.ts still owns the tool-round loop and calls
 * this once per round; there is deliberately no second copy of that loop here.
 *
 * A streaming provider receives the caller's own callbacks, so text and provider reasoning reach
 * the live buffer while the round is still running. The returned `streamedLive` flag is what tells
 * loop.ts whether any text already sent this round is provisional: a tool-call round on a
 * streaming provider must trigger onDiscard before the tools execute, because that text was the
 * model thinking aloud, not the turn's reply. A non-streaming fallback never sent anything early,
 * so it never discards.
 *
 * On a non-streaming provider, the caller still asked for a stream. Only the round that ends
 * without tool calls is delivered (content once, reasoning once): text from a tool-call round was
 * never sent live, and loop.ts has no provisional buffer to clear in that case. A provider that
 * answers a streaming request with ordinary JSON is already handled a layer down — the adapters
 * deliver that whole reply through onDelta themselves.
 *
 * Steps are the harness's own view of a tool call, carried on the same TurnStream but never
 * derived from provider output: loop.ts reports one when a tool starts and updates the same id
 * when it finishes. They are what the chat can show when a model exposes no reasoning at all —
 * and unlike reasoning, an "ok"/"error" step is ground truth about what actually ran, not a claim.
 *
 * @api-declaration
 * TurnStep — one observed tool call: id, human label, running/ok/error, and its duration on end
 * TurnStream — the caller's live-delivery callbacks: onDelta, optional onReasoningDelta,
 *   onDiscard (clear the provisional text of the round that just ended in tool calls), and
 *   optional onStepStart/onStepEnd (report the tool call the loop is executing)
 * completeRound(llm, messages, tools, options, stream?) — makes one provider call; returns the
 *   LlmTurn plus whether this round's text was delivered live
 *
 * @contract
 *   assertions:
 *     purity:          impure (delegates to the LlmProvider)
 *     state_ownership: []
 *     external_io:     [the LlmProvider]
 */

import type { LlmCompleteOptions, LlmMessage, LlmProvider, LlmTurn, ToolDefinition } from '../io/llm/types.js';

/** One tool call as the harness observed it. `id` is the provider's tool-call id, so a start and
 *  its end update the same entry; `status` is mechanical, never the model's own claim. */
export interface TurnStep {
  id: string;
  /** Human-readable, from describeToolCall — e.g. "Checked your calendar". */
  label: string;
  status: 'running' | 'ok' | 'error';
  /** Set on end only. Milliseconds the handler took, not the model's thinking time. */
  durationMs?: number;
}

export interface TurnStream {
  /** A chunk of reply text for the live buffer. */
  onDelta: (text: string) => void;
  /** A chunk of provider-native reasoning. Never mixed into onDelta's text. */
  onReasoningDelta?: (reasoning: string) => void;
  /** The round just ended in tool calls, so whatever onDelta sent for it was provisional — the
   *  caller must clear its live text buffer. The turn itself continues. */
  onDiscard?: () => void;
  /** A tool call is about to run. Absent on callers that only render text (the OpenAI-shaped SSE
   *  path), which is why both step callbacks are optional. */
  onStepStart?: (step: TurnStep) => void;
  /** The same tool call finished: status ok/error plus how long the handler took. */
  onStepEnd?: (step: TurnStep) => void;
}

export interface RoundResult {
  turn: LlmTurn;
  /** True only when this round used the provider's live stream, whether or not it emitted text. */
  streamedLive: boolean;
}

export async function completeRound(
  llm: LlmProvider,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  options: LlmCompleteOptions,
  stream?: TurnStream,
): Promise<RoundResult> {
  if (stream && llm.completeStream) {
    const turn = await llm.completeStream(messages, tools, stream.onDelta, options, stream.onReasoningDelta);
    return { turn, streamedLive: true };
  }

  const turn = await llm.complete(messages, tools, options);

  // Stream requested, provider can't do it: deliver the final round only, once each. A tool-call
  // round's text is deliberately not delivered — there was no live buffer to correct, and sending
  // it would show text the turn is about to discard conceptually.
  if (stream && turn.toolCalls.length === 0) {
    if (turn.message.content) stream.onDelta(turn.message.content);
    if (turn.reasoning) stream.onReasoningDelta?.(turn.reasoning);
  }

  return { turn, streamedLive: false };
}
