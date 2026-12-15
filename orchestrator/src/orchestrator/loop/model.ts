/**
 * @file orchestrator/src/orchestrator/loop/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the small message and log adapters one turn builds on
 * @description
 * Everything here is input in, derived value out, with no IO and no state: the system-message
 * amendment, the two tool-budget notes, the compact tool-call formatter, and the download-id
 * reader for a tool result. Moved verbatim from loop.ts; the loop imports them, nothing else does.
 *
 * throwIfAborted deliberately does not live here. It reads only the signal, so it would be pure,
 * but it is the loop's cancellation seam rather than a message adapter — every abort check stays
 * readable in ./runTurn.ts, beside the steps whose order it guards.
 *
 * @api-declaration
 * downloadIdOf(result) — the top-level download_id a tool result carries, if any
 * formatToolCall(call) — one compact `name(args)` string for a warning/error trail; never control
 *   flow, arguments truncated so a pasted document cannot flood the log
 * toolBudgetNote(maxToolRounds) — the system note stating the turn's tool budget up front
 * toolBudgetSpentNote(maxToolRounds) — the closing note for the tools-free final call
 * withSystemNote(messages, note) — a copy with the note appended to the first system message (or a
 *   new first system message when the caller supplied none); the caller's objects are not mutated
 *
 * @contract
 *   assertions:
 *     purity:          pure (string/array derivation only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmMessage, ToolCall } from '../../io/llm/types.js';

/**
 * The download id a tool result carries, if any. One small shape rather than a general
 * introspection helper: the only tools that record a downloadable file today are the IRC ones, and
 * an error result carries no `download_id` at all, so this is naturally a no-op on failure.
 */
export function downloadIdOf(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const id = (result as Record<string, unknown>).download_id;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** One tool call, compactly, for a warning/error trail — arguments truncated so a pasted document
 *  can't flood the log. Never used for control flow. */
export function formatToolCall(call: ToolCall): string {
  let args: string;
  try {
    args = JSON.stringify(call.arguments) ?? String(call.arguments);
  } catch {
    args = String(call.arguments);
  }
  return `${call.name}(${args.length > 160 ? `${args.slice(0, 157)}...` : args})`;
}

/** Stated before the first round, so the model knows the shape of the turn it's in without being
 *  told how to behave in it. */
export function toolBudgetNote(maxToolRounds: number): string {
  return (
    `Tool budget for this turn: up to ${maxToolRounds} rounds of tool calls, with each round's ` +
    `results available before the next. If the budget runs out before everything is done, the turn ` +
    `still closes with a reply, and the user can continue in a follow-up message.`
  );
}

/** Stated on the closing, tools-free call: the budget is spent, and the model gets to report where
 *  things stand rather than pretend the turn was complete. The "no pressure" framing matters — a
 *  model that thinks this is its last chance is more likely to overclaim what it finished. */
export function toolBudgetSpentNote(maxToolRounds: number): string {
  return (
    `The ${maxToolRounds}-round tool budget for this turn is now spent, so no tools are available ` +
    `on this call. Reply from the results above — anything not reflected there didn't happen this ` +
    `turn. There's no pressure to have finished everything: whatever is left can be picked up in ` +
    `the user's next message, so it's fine to say what's done and what remains.`
  );
}

/** Appends a note to the turn's existing system message, or adds one if the caller supplied none.
 *  It amends the *first* system message rather than appending a second: anthropic.ts reads only
 *  the first and drops the rest, so a second one would be silently ignored there — this has to
 *  behave identically across providers (principles.md §6). Returns a copy; the caller's own
 *  message objects are never mutated. */
export function withSystemNote(messages: LlmMessage[], note: string): LlmMessage[] {
  const index = messages.findIndex((m) => m.role === 'system');
  if (index === -1) return [{ role: 'system', content: note }, ...messages];
  const copy = messages.slice();
  copy[index] = { ...messages[index], content: `${messages[index].content}\n\n${note}` };
  return copy;
}
