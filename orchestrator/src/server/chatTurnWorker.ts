/**
 * @file orchestrator/src/server/chatTurnWorker.ts
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — the executor a durable turn's coordinator runs
 * @description
 * The one join between the transport-free turn body (server/chatTurnExecution.ts) and the durable
 * machinery around it: it loads the accepted payload, builds the TurnStream that feeds the live
 * projection, and runs the turn under the worker's own AbortSignal. Nothing here decides what the
 * turn means — it is the wiring the synchronous path's inline SSE block used to be, minus the
 * response.
 *
 * The projection is fed rather than the client, which is the whole inversion: a delta that arrives
 * while no browser is watching still lands in the replayable buffer, so the reply the user reads
 * when they come back is the reply that was generated, not a gap where the tab was suspended.
 *
 * `onDiscard` mirrors the provider round that ended in tool calls: the provisional text shown for
 * that round must disappear from the buffer, while reasoning stays. Getting this wrong is visible
 * as tool-call chatter leaking into the saved reply, which is why the projection owns the clear
 * (turnLiveProjection.ts's `discard`) rather than this file splicing strings.
 *
 * `onStepStart`/`onStepEnd` feed the projection the same way, so the chat can show the tool calls
 * themselves alongside the model's reasoning. They are the one part of the trace that does not
 * depend on the provider exposing reasoning at all.
 *
 * @api-declaration
 * createTurnExecutor(deps) — the TurnCoordinatorDeps['execute'] function.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, LLM via executeChatTurn, the projection)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM, the live projection]
 */

import type { ChatTurnRecord, ChatTurnStore } from '../io/chatTurns.js';
import type { TurnLiveProjection } from '../orchestrator/turnLiveProjection.js';
import type { TurnStep } from '../orchestrator/streamingTurn.js';
import { executeChatTurn, type ChatTurnExecutionDeps, type ChatTurnPayload } from './chatTurnExecution.js';

export interface TurnWorkerDeps extends ChatTurnExecutionDeps {
  chatTurns: ChatTurnStore;
  turnLive: TurnLiveProjection;
}

export function createTurnExecutor(deps: TurnWorkerDeps) {
  return async function execute(
    turn: ChatTurnRecord,
    userId: string,
    controller: AbortController,
  ): Promise<{ reply: string; reasoning?: string }> {
    const { chatId, turnId } = turn;
    // Re-read rather than trusting the row passed in: the claim this worker just won is what
    // makes the payload authoritative, and `claim` returns the refused-turn shape without it.
    const intent = await deps.chatTurns.loadIntent(userId, chatId, turnId);
    if (!intent) throw new Error('the accepted turn has no payload to run');

    const stream = {
      onDelta: (text: string) => {
        // A delta that arrives after a Stop is dropped rather than buffered — the turn is already
        // unwinding, and provider buffers flush one last fragment after an abort.
        if (!controller.signal.aborted) deps.turnLive.delta(userId, chatId, turnId, text);
      },
      onReasoningDelta: (text: string) => {
        if (!controller.signal.aborted) deps.turnLive.reasoning(userId, chatId, turnId, text);
      },
      onDiscard: () => deps.turnLive.discard(userId, chatId, turnId),
      onStepStart: (step: TurnStep) => {
        if (!controller.signal.aborted) deps.turnLive.stepStart(userId, chatId, turnId, step);
      },
      onStepEnd: (step: TurnStep) => {
        if (!controller.signal.aborted) deps.turnLive.stepEnd(userId, chatId, turnId, step);
      },
    };

    const result = await executeChatTurn(
      deps,
      userId,
      chatId,
      chatId,
      intent as ChatTurnPayload,
      stream,
      controller.signal,
    );
    return { reply: result.reply, ...(result.reasoning !== undefined ? { reasoning: result.reasoning } : {}) };
  };
}
