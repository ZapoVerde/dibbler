/**
 * @file orchestrator/src/orchestrator/loop/runTurn.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — the minimal agentic loop (docs/spec.md §4, steps 2-8; the
 * write-time hint and read-time render tick are deliberately not implemented yet, per the build
 * order — both are additive to this path)
 * @description
 * Sequences calls to the LLM and to tool handlers. Owns no state and does no direct IO of its
 * own — every side effect goes through the LlmProvider or PostgresClient it's given. The only
 * decision this file makes is mechanical (which tool name the LLM asked for, how many rounds to
 * allow); it never interprets what a message or tool result *means* — that's the LLM's job alone,
 * per principles.md §2.
 *
 * Each tool call gets its own withUserScope transaction — simplest correct thing for a single
 * request scoped to one user_id throughout (principles.md §4); nothing here batches multiple
 * tool calls into one transaction, since nothing yet needs that.
 *
 * runTurn wraps its entire body in runWithCallContext (io/llm/callContext.ts) exactly once, keyed
 * off opts.taskId/taskKind — every llm.complete() call made during the turn, including one a tool
 * handler triggers internally (e.g. classify_section's own forced-schema call), automatically
 * inherits it without this file or the tool needing to pass anything extra, since they all share
 * the one gated LlmProvider instance closed over since boot (principles.md §14).
 *
 * Cancellation is one signal for the whole turn: either the caller's own RunTurnOptions.signal, or
 * (when it supplies none) a controller this function registers in turnAbort.ts under opts.taskId
 * and unregisters in its finally. The signal is checked between rounds and after every tool
 * handler, and forwarded to every provider call, so a Stop button stops the work at the next seam
 * rather than after the whole loop drains. The one deliberate limit: a tool handler already inside
 * db.withUserScope completes before the abort is observed — cancelling a transaction mid-flight
 * would be a different, larger design. throwIfAborted stays here, not in ./model.ts: it is that
 * cancellation seam, not a message adapter.
 *
 * runTurnInner remained one function on purpose: it is a single ordered sequence, and every step —
 * abort checks, the streamed-live discard, per-call scoping, message pushes — depends on the step
 * before it. Only the shapes (./types.ts) and message/log adapters (./model.ts) moved.
 *
 * @api-declaration
 * runTurn(options: RunTurnOptions) — drives one user message through to a final chat reply,
 *   executing any tool calls the LLM requests along the way. maxToolRounds bounds *tool-executing*
 *   rounds only; after that budget is spent, one final completion is made with tools disabled so
 *   the model answers from the results it already has, rather than the turn being thrown away.
 *   Both halves are stated to the model explicitly (a system-prompt note for the budget up front,
 *   a closing note about where the turn stands once it's spent), since a model can't account for
 *   rounds the loop never told it about. Returns { content, focusedNoteId, reasoning }:
 *   focusedNoteId is Canvas's hook — the id a tool's own focusHint (toolRegistry.ts) surfaced,
 *   last-one-wins across every tool call this turn, undefined if none did. reasoning is the joined
 *   provider reasoning across every round this turn, blank-line separated, undefined if the model
 *   exposed none; it is never reply content. This loop never asks what any of it *means* (still
 *   principles.md §2) — it only relays what the provider and tools themselves declared.
 *   When the caller's TurnStream has the step callbacks, each tool call is reported as one
 *   TurnStep: started before the handler runs, ended with ok/error and its duration after. That is
 *   the only evidence a model with no reasoning can offer a chat — and unlike reasoning it is the
 *   harness's observation, not the model's claim.
 *
 * @contract
 *   assertions:
 *     purity:          impure (drives LLM + DB IO wrappers)
 *     state_ownership: []
 *     external_io:     []
 */
import { randomUUID } from 'node:crypto';
import { log, runWithRequestId } from '../../io/logger.js';
import type { LlmMessage } from '../../io/llm/types.js';
import { runWithCallContext, type LlmCallKind } from '../../io/llm/callContext.js';
import { describeToolCall } from '../describeToolCall.js';
import { completeRound } from '../streamingTurn.js';
import { registerTurnAbort, unregisterTurnAbort } from '../turnAbort.js';
import { beginTurnStatus, clearTurnStatus, noteTurnDownload, setTurnStatus } from '../turnStatus.js';
import { logToolCall } from '../../io/toolUsageLog.js';
import { CHART_GUIDANCE } from '../../util/chartGuidance.js';
import { appendMissingDisplayParts } from '../../util/chartDisplay.js';
import {
  downloadIdOf,
  formatToolCall,
  toolBudgetNote,
  toolBudgetSpentNote,
  withSystemNote,
} from './model.js';
import type { RunTurnOptions, RunTurnResult } from './types.js';

export async function runTurn(opts: RunTurnOptions): Promise<RunTurnResult> {
  const requestId = randomUUID();
  const callContext = {
    taskId: opts.taskId,
    kind: opts.taskKind ?? ('chat' as LlmCallKind),
    userId: opts.userId,
    // Every provider call this turn makes shares the turn's request id, so the usage page can
    // group tool rounds and nested classification calls back into one turn.
    turnId: requestId,
    chatId: opts.chatId,
  };
  // A caller-owned signal stays the caller's to abort; only an internally created controller is
  // this turn's to unregister, so one attempt's cleanup can never cancel another under the key.
  const ownController = opts.signal ? undefined : registerTurnAbort(opts.taskId);
  const signal = opts.signal ?? ownController!.signal;
  try {
    return await runWithRequestId(requestId, () => runWithCallContext(callContext, () => runTurnInner(opts, signal)));
  } finally {
    if (ownController) unregisterTurnAbort(opts.taskId, ownController);
    clearTurnStatus(opts.taskId);
  }
}

async function runTurnInner(opts: RunTurnOptions, signal: AbortSignal): Promise<RunTurnResult> {
  const { userId, systemPrompt, model, sampling, llm, db, tools, maxToolRounds = 10 } = opts;

  // A fresh turn starts with no label and no leftover downloads from a previous turn whose final
  // poll may never have run (a closed tab). The label is cleared again on the way out; the
  // downloads list deliberately is not, so a late poll can still save the file this turn produced.
  beginTurnStatus(opts.taskId);

  // The manifest is recomputed on every round below, not captured once: a turn-scoped registry
  // (toolDiscovery.ts) grows when the model calls load_tools, and the next round must offer those
  // schemas. This first read is only for deciding whether the budget/chart notes are relevant.
  const initialToolManifest = tools.definitions();

  let messages: LlmMessage[] = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push(...opts.messages);
  // Told up front, not just at the cap: a model can't budget rounds it was never told it had.
  // Only when tools are actually offered — a tools-free turn has nothing to budget.
  if (initialToolManifest.length > 0) {
    messages = withSystemNote(messages, toolBudgetNote(maxToolRounds));
    // Charts are a reply format, not a tool call, so the only place the model can learn they
    // exist is the system note. Offered only when tools are present: a tools-free turn has no
    // household data to chart, and the note would be noise.
    messages = withSystemNote(messages, CHART_GUIDANCE);
  }

  log.info(`runTurn start`, { userId, provider: llm.name, model, historyLength: opts.messages.length });

  let focusedNoteId: string | undefined;
  const toolCallTrace: string[] = [];
  const reasoningParts: string[] = [];
  // Markdown a tool produced that the answer should carry even if the model forgot to repeat it:
  // a chart fence, an artifact image link. Collected in call order; appended to the final reply
  // only when the model's own text does not already contain it.
  const displayParts: string[] = [];

  // maxToolRounds counts *tool* rounds, not LLM calls. Each pass through this loop may execute
  // tools; once that budget is spent the loop makes one more completion with tools disabled, so
  // the model can turn the results it already has into an actual reply. Before 2026-10-21 the
  // loop spent its last pass executing tool calls and then threw without ever asking for that
  // reply — so any turn that used its whole budget failed, and the tool results from the final
  // round were discarded.
  for (let round = 0; ; round++) {
    throwIfAborted(signal);
    const toolsExhausted = round >= maxToolRounds;
    if (toolsExhausted && maxToolRounds > 0) {
      log.warn(`runTurn hit maxToolRounds (${maxToolRounds}) — requesting a final reply with tools disabled`, {
        userId,
        toolCalls: toolCallTrace,
      });
    }

    const callMessages = toolsExhausted ? withSystemNote(messages, toolBudgetSpentNote(maxToolRounds)) : messages;
    const roundToolManifest = toolsExhausted ? [] : tools.definitions();
    const { turn, streamedLive } = await completeRound(
      llm,
      callMessages,
      roundToolManifest,
      { model, ...sampling, signal },
      opts.stream,
    );
    messages.push({
      ...turn.message,
      toolCalls: turn.toolCalls.length > 0 ? turn.toolCalls : undefined,
    });
    // Every round counts, tool-call rounds included: reasoning is what the model thought while it
    // was working, not only what preceded the final answer. It is never reply text.
    if (turn.reasoning) reasoningParts.push(turn.reasoning.trim());

    if (turn.toolCalls.length === 0) {
      log.info(`runTurn done`, { userId, rounds: round + 1 });
      const reasoning = reasoningParts.filter(Boolean).join('\n\n').trim();
      // A chart or artifact the tool produced is part of the answer even if the model described
      // it rather than re-emitting the fence. Append only what is missing, in tool-call order, so
      // a model that did include the fence is never given a duplicate chart.
      const content = appendMissingDisplayParts(turn.message.content, displayParts);
      return {
        content,
        focusedNoteId,
        ...(reasoning ? { reasoning } : {}),
        usedTools: toolCallTrace.length > 0,
      };
    }

    if (toolsExhausted) {
      // The tools-free call above can't produce one from a conforming provider. If one somehow
      // does, there is nothing left to execute and no way to make progress — fail with the trace
      // rather than spin forever.
      throw new Error(
        `runTurn got tool call(s) (${turn.toolCalls.map((call) => call.name).join(', ')}) on the final reply after maxToolRounds (${maxToolRounds}) tool rounds — tools were not offered on that call`,
      );
    }

    // Only a live stream leaves provisional text behind. onDiscard runs before any tool handler,
    // so the caller's buffer is cleared for the next round's text, and never on the final
    // no-tool round (which returns above). Reasoning is deliberately not discarded.
    if (streamedLive) opts.stream?.onDiscard?.();

    for (const call of turn.toolCalls) {
      toolCallTrace.push(formatToolCall(call));
      log.info(`tool call: ${call.name}`, { userId, toolCallId: call.id });
      // The one label both the status side channel and the step event use, so a chat that shows
      // steps and a chat that polls status cannot describe the same call differently.
      const stepLabel = describeToolCall(call.name, call.arguments);
      setTurnStatus(opts.taskId, stepLabel);
      opts.stream?.onStepStart?.({ id: call.id, label: stepLabel, status: 'running' });
      // A model can hallucinate the name of a catalogued-but-unloaded tool. Resolve that
      // mechanically: activate it for the next round and ask for a retry, never run it with
      // arguments guessed against a schema the model was not shown. Still the model's choice —
      // the harness only makes its choice possible (principles.md §2).
      const activeTool = tools.get(call.name);
      const wasUnloaded =
        activeTool === undefined &&
        tools.activate !== undefined &&
        tools.catalog().some((entry) => entry.name === call.name);
      if (wasUnloaded) {
        tools.activate!([call.name]);
      }
      const tool = wasUnloaded ? undefined : activeTool;

      const startedAt = Date.now();
      let resultPayload: unknown;
      try {
        resultPayload = await db.withUserScope(userId, async (session) => {
          if (wasUnloaded) {
            return {
              error:
                `tool "${call.name}" was not loaded in the previous round; it is now available. ` +
                'Call it again with the correct arguments.',
            };
          }
          if (!tool) return { error: `unknown tool: ${call.name}` };
          try {
            return await tool.handler(call.arguments, { userId, db: session, chatId: opts.chatId });
          } catch (err) {
            log.error(`tool ${call.name} threw`, err);
            return { error: err instanceof Error ? err.message : String(err) };
          }
        });
      } catch (err) {
        await logToolCall(db, {
          userId,
          toolName: call.name,
          domainId: tool?.domain?.id,
          startedAt,
          outcome: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
        // The turn is about to fail, but the trace should still close the call it opened rather
        // than leave a permanently "running" step in any buffer that outlives the throw.
        opts.stream?.onStepEnd?.({
          id: call.id,
          label: stepLabel,
          status: 'error',
          durationMs: Date.now() - startedAt,
        });
        throw err;
      }

      // Measured before the usage write: the step's duration is the handler's, not the logging's.
      const durationMs = Date.now() - startedAt;
      const failed = typeof resultPayload === 'object' && resultPayload !== null && 'error' in resultPayload;
      await logToolCall(db, {
        userId,
        toolName: call.name,
        domainId: tool?.domain?.id,
        startedAt,
        outcome: failed ? 'error' : 'ok',
        error: failed ? String((resultPayload as { error: unknown }).error) : null,
      });

      // An unloaded or unknown tool produced an error payload without a handler, so it is an error
      // step too: the trace must never imply work happened that did not.
      const stepFailed = wasUnloaded || !tool || failed;
      opts.stream?.onStepEnd?.({
        id: call.id,
        label: stepLabel,
        status: stepFailed ? 'error' : 'ok',
        durationMs,
      });

      // The handler's own transaction has committed by now; the abort stops the turn before its
      // result is fed back to the model, rather than pretending the round completed.
      throwIfAborted(signal);

      if (tool?.focusHint) {
        try {
          const hint = tool.focusHint(resultPayload);
          if (hint) focusedNoteId = hint;
        } catch (err) {
          log.error(`tool ${call.name}'s focusHint threw`, err);
        }
      }

      if (tool?.displayHint) {
        try {
          const hint = tool.displayHint(resultPayload);
          if (hint) displayParts.push(hint);
        } catch (err) {
          log.error(`tool ${call.name}'s displayHint threw`, err);
        }
      }

      // A tool that saved a file records its row id on the result. The browser never sees a tool
      // result (loop.ts feeds it to the model and nowhere else), but it should still be able to
      // save the file that just landed, so the id goes on the status side channel the open chat
      // already polls (turnStatus.ts). Shallow on purpose: only the tool's own top-level field.
      const downloadId = downloadIdOf(resultPayload);
      if (downloadId) noteTurnDownload(opts.taskId, downloadId);

      messages.push({
        role: 'tool',
        toolCallId: call.id,
        content: JSON.stringify(resultPayload),
      });
    }
  }
}

/** One cancellation point for the whole loop: the caller's Stop (or the internal controller's)
 *  surfaces as the same AbortError a fetch produces, never a provider-specific error shape. */
function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
}
