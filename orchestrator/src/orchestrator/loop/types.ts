/**
 * @file orchestrator/src/orchestrator/loop/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public option and result shapes of one chat turn
 * @description
 * Type-only module: the contract between runTurn's caller and the loop that implements it. These
 * declarations moved here verbatim from loop.ts so the loop module (and any phase split out of it)
 * can name the shapes without importing the loop itself; behaviour stays in ./runTurn.ts.
 *
 * @api-declaration
 * RunTurnOptions — everything one turn needs: user/task attribution, history, provider and
 *   sampling overrides, the turn's llm/db/tools, the tool-round budget, an optional cancellation
 *   signal and live stream, and the chat the turn belongs to
 * RunTurnResult — { content, focusedNoteId?, reasoning?, usedTools }; focusedNoteId is Canvas's
 *   focus hook, reasoning is the provider's own reasoning and never reply content, usedTools says
 *   whether this turn called at least one tool (the history-replay policy's middle condition)
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { LlmCallKind } from '../../io/llm/callContext.js';
import type { LlmMessage, LlmProvider } from '../../io/llm/types.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { TurnStream } from '../streamingTurn.js';
import type { ToolRegistry } from '../toolRegistry.js';

export interface RunTurnOptions {
  userId: string;
  /** What this whole turn — the main reasoning calls and any tool-triggered classification call
   *  nested inside it — is attributed to for principles.md §14's gate: a chat_id for a live
   *  conversation, a scheduled_jobs.job_id for an unattended agent_routine dispatch. Required,
   *  not defaulted, since a call with no real task behind it is exactly what §14 exists to
   *  prevent. */
  taskId: string;
  /** Defaults 'chat' — the workspace's own conversation. Set 'agent_routine' for a dispatched
   *  routine so llmGate.ts's cap/kill-switch logic applies to this turn's calls. */
  taskKind?: LlmCallKind;
  /** The full conversation so far, ending in the latest user turn. A caller fronting a
   *  stateless HTTP API (one that resends the whole history each request, e.g. an
   *  OpenAI-shaped chat endpoint) passes it straight through; systemPrompt is a convenience
   *  for callers that don't already have one in messages (e.g. verification scripts). */
  messages: LlmMessage[];
  systemPrompt?: string;
  /** Per-request model override (e.g. from a chat client's own model picker) — passed straight
   *  through to every provider call this turn makes. Unset means the provider's own
   *  configured default. Nested calls a tool makes on its own (e.g. classifyNote's forced-schema
   *  call) are untouched by this — they're a separate llm.complete() invocation entirely, not
   *  routed through runTurn. */
  model?: string;
  /** Per-request sampling overrides (a persisted chat session's own params — see
   *  io/chatSessions.ts), forwarded to every provider call this turn makes. Unset fields
   *  fall through to the provider's own defaults, same as model above. */
  sampling?: { temperature?: number; topP?: number; maxTokens?: number };
  llm: LlmProvider;
  db: PostgresClient;
  tools: ToolRegistry;
  maxToolRounds?: number;
  /** Caller-supplied cancellation (a Stop button, a dropped client). When absent, runTurn
   *  registers its own controller under taskId (turnAbort.ts) so abortTurn(taskId) can still find
   *  it. Either way the same signal is checked between rounds and after each tool handler, and
   *  passed to every provider call. */
  signal?: AbortSignal;
  /** Optional live delivery. When set and the provider implements completeStream, text and
   *  reasoning arrive while each round runs; a round that ends in tool calls calls onDiscard so
   *  the caller can clear the provisional text it already showed. Absent means the old
   *  non-streaming behavior, unchanged. */
  stream?: TurnStream;
  /** The persisted chat this turn belongs to, when one exists. runTurn forwards it into the call
   *  context so a tool that saves an artifact records it against the chat rather than only the
   *  task. Undefined for a stateless turn (Open WebUI) and for a standalone system call. */
  chatId?: string;
}

export interface RunTurnResult {
  content: string;
  /** The id a tool's focusHint surfaced this turn (Canvas) — last one wins across every tool call
   *  made in the turn, undefined if none of them declared one. */
  focusedNoteId?: string;
  /** Provider reasoning joined across every round this turn ('\n\n' separated, trimmed),
   *  undefined when no round exposed any. Never reply content. */
  reasoning?: string;
  /** Whether at least one tool call was issued this turn, including a call the harness declined
   *  to execute because the tool was catalogued but not loaded. Persisted with the assistant row
   *  so the 'tool-call-turns' ReasoningHistory policy can decide whether to carry its reasoning. */
  usedTools: boolean;
}
