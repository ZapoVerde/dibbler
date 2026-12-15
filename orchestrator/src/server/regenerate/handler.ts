/**
 * @file orchestrator/src/server/regenerate/handler.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — regeneration of one persisted assistant reply as a new
 *   preserved variant
 * @description
 * The LLM half of the swipe model (io/chatMessageVariants.ts, chatSessions.ts's recordSwipe): asks
 * the model for another answer to the *same* user message, and stores the result as a new variant
 * of the assistant row the user is looking at, leaving the previous answer intact as swipe #0. The
 * row's active content/reasoning then mirror the new reply, which is exactly what getChat, a fork,
 * and prompt history read, so no later message and no other table needs touching.
 *
 * Unlike POST /v1/chat/completions this writes no user row: the preceding user message already
 * exists and is the prompt. That is why the request is keyed by the assistant message id rather
 * than by a resent history — and why the target must be the chat's actual last message, the same
 * tail rule the swipe route applies. A reply followed by a trailing user row (a failed or stopped
 * turn) is history, not the end of the conversation, and regenerating it would silently change a
 * turn the user can no longer see. Two further shapes have no prompt to run: an assistant row with
 * nothing before it, and a preceding history that doesn't end in a user message (two assistant rows
 * in a row can only come from a store-level anomaly) — both are 409, not a model call.
 *
 * The turn is prepared exactly as a fresh one (chatTurnPreparation.ts): the chat's own params,
 * connection, tool allow-list, system prompt, memory injection and live-window trim all apply; only
 * the user-message write is absent. No title is generated — this is not the first reply — and the
 * canvas focus is updated only for a successful turn that surfaced one, best-effort, because an
 * ancillary write must never turn a saved variant into a failed reply.
 *
 * Error discipline mirrors handleChatCompletions so an SSE response always terminates: a Stop (or
 * a dropped client, via the same controller) before headers is 499 { error: 'stopped' }, after
 * headers a dibbler_error frame with aborted:true; a provider failure is 500 before headers and
 * aborted:false after. Nothing is recorded on either path — the old active content is untouched,
 * which is what makes a Stop feel like nothing happened rather than like a broken variant. A
 * variant write that fails after deltas already reached the client ends the stream with an error
 * frame and no finish chunk, for the same reason.
 *
 * The public shapes live in ./types.ts and the failure classification in ./model.ts; this file is
 * the sequence plus finishWithError, the one place a regeneration ends without a variant. That
 * helper stays here because it writes to the response, while ./model.ts stays pure.
 *
 * @api-declaration
 * regenerateChatMessage({ deps, userId, chatId, messageId, stream, res }) — runs one regeneration.
 *   Returns { status, body } when the caller should still write a JSON response (non-streaming, or
 *   a failure before any SSE header), or { streamed: true } once it has written and ended the SSE
 *   response itself. The caller must not touch `res` after either shape.
 *
 * @contract
 *   assertions:
 *     purity:          impure (LLM via runTurn, Postgres via the chat store)
 *     state_ownership: []
 *     external_io:     [LLM, Postgres, outbound HTTP response when streaming]
 */

import type { ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import type { StoredChatMessage } from '../../io/chatSessions.js';
import type { LlmMessage } from '../../io/llm/types.js';
import { runTurn } from '../../orchestrator/loop.js';
import type { TurnStream } from '../../orchestrator/streamingTurn.js';
import { isAbortError, registerTurnAbort, unregisterTurnAbort } from '../../orchestrator/turnAbort.js';
import { attachStoredImages } from '../../io/chatImages.js';
import { createChatCompletionStream, type ChatCompletionStream } from '../chatCompletionStream.js';
import { storedMessageToLlmMessage } from '../chatTurnMessages.js';
import { prepareChatTurn, resolveTurnLlm, type PreparedChatTurn } from '../chatTurnPreparation.js';
import { failureInfo } from './model.js';
import type { RegenerateArgs, RegenerateResult } from './types.js';

export async function regenerateChatMessage({
  deps,
  userId,
  chatId,
  messageId,
  stream: wantsStream,
  res,
}: RegenerateArgs): Promise<RegenerateResult> {
  const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
  if (!detail) {
    log.info('regenerate: unknown chat', { userId, chatId, messageId });
    return { status: 404, body: { error: 'not found' } };
  }

  // The same tail rule as the swipe route: variants belong to the message the conversation ends
  // on. Checking the last message itself (not "the last assistant message") is what rejects a
  // reply followed by a trailing user row — that reply is no longer what the conversation ends on.
  const targetIndex = detail.messages.length - 1;
  const target = detail.messages[targetIndex];
  if (!target || target.role !== 'assistant' || target.messageId !== messageId) {
    log.info('regenerate: target is not the chat\'s last assistant message', { userId, chatId, messageId });
    return {
      status: 404,
      body: { error: "not found — regeneration applies only to the chat's current last assistant message" },
    };
  }

  // The existing user message is the prompt; a regeneration with no preceding user turn has
  // nothing to ask the model. Reported as a conflict rather than a 404: the message exists, the
  // conversation shape just can't support another answer.
  const history: LlmMessage[] = detail.messages
    .slice(0, targetIndex)
    .map(storedMessageToLlmMessage);
  const lastBefore = history[history.length - 1];
  if (!lastBefore) {
    log.info('regenerate: no history before the target reply', { userId, chatId, messageId });
    return { status: 409, body: { error: 'nothing to regenerate — the reply has no conversation before it' } };
  }
  if (lastBefore.role !== 'user') {
    log.info('regenerate: history before the target reply does not end in a user message', {
      userId,
      chatId,
      messageId,
      lastRole: lastBefore.role,
    });
    return { status: 409, body: { error: 'nothing to regenerate — the reply is not preceded by a user message' } };
  }

  const { turnLlm, turnDefaultModel, supportsVision, reasoningHistory } = await resolveTurnLlm(
    deps,
    detail.session.params,
    chatId,
  );

  // A regenerated reply is another answer to the same question, so it must see the same photo the
  // original turn did. Without this, swiping a reply about a receipt silently loses the image and
  // the model answers from memory — the exact failure this whole path exists to stop.
  const historyWithImages = deps.chatImageStore
    ? await attachStoredImages(
        { db: deps.db, store: deps.chatImageStore },
        { userId, chatId },
        history,
        detail.messages.slice(0, targetIndex),
        supportsVision,
      )
    : history;

  let prepared: PreparedChatTurn;
  try {
    prepared = await prepareChatTurn({
      deps,
      userId,
      chatId,
      sessionParams: detail.session.params,
      toolNames: detail.session.toolNames,
      messagesForLlm: historyWithImages,
      turnLlm,
      turnDefaultModel,
      reasoningHistory,
      // No request-level model picker here: this is not a new request, so the chat's stored params
      // (and, failing those, the resolved connection's default) decide.
      modelOverride: undefined,
      promptStackId: detail.session.promptStackId,
    });
  } catch (err) {
    // Nothing has been written to the response yet, so this is still an ordinary JSON status —
    // and no variant exists to preserve. Same diagnosable 500 a fresh turn gives for a setup
    // failure (a settings read that threw), rather than startHttpServer's bare "internal error".
    log.error(`failed to prepare the regeneration for chat ${chatId}`, err);
    const message = err instanceof Error ? err.message : String(err);
    return { status: 500, body: { error: message } };
  }

  // One controller per regeneration, registered under the chat id like any other turn, so the
  // Stop button (POST /v1/chat/abort) and GET /v1/chat/status reach it. runTurn is handed this
  // signal and therefore does not register a second controller.
  const controller = registerTurnAbort(chatId);
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);

  let writer: ChatCompletionStream | undefined;

  try {
    const turnWriter = wantsStream
      ? createChatCompletionStream({ res, model: prepared.echoedModel })
      : undefined;
    writer = turnWriter;
    // Deltas after a Stop are dropped rather than shown, same as the completions handler: the turn
    // is already unwinding and a provider may flush one last fragment after the abort.
    const turnStream: TurnStream | undefined = turnWriter
      ? {
          onDelta: (text) => {
            if (!controller.signal.aborted) turnWriter.text(text);
          },
          onReasoningDelta: (text) => {
            if (!controller.signal.aborted) turnWriter.reasoning(text);
          },
          onDiscard: () => turnWriter.discard(),
        }
      : undefined;

    let reply: string;
    let reasoning: string | undefined;
    let usedTools = false;
    let focusedNoteId: string | null | undefined;
    try {
      ({ content: reply, focusedNoteId, reasoning, usedTools } = await runTurn({
        userId,
        // The chat itself is the task: same attribution a fresh persisted turn uses, so a
        // regeneration is metered against the conversation it belongs to.
        taskId: chatId,
        chatId,
        messages: prepared.messagesForLlm,
        systemPrompt: prepared.systemPrompt,
        model: prepared.model,
        sampling: {
          temperature: detail.session.params.temperature,
          topP: detail.session.params.top_p,
          maxTokens: detail.session.params.max_tokens,
        },
        llm: turnLlm,
        db: deps.db,
        tools: prepared.sessionTools,
        signal: controller.signal,
        stream: turnStream,
      }));
    } catch (err) {
      if (isAbortError(err)) {
        log.info('chat regeneration stopped before it produced a reply', { userId, chatId, messageId });
        return finishWithError(turnWriter, res, { status: 499, aborted: true, message: 'stopped', frameMessage: 'Stopped' });
      }
      log.error(`regeneration failed for chat ${chatId}`, err);
      return finishWithError(turnWriter, res, failureInfo(err));
    }

    // A Stop that landed after the provider returned but before the variant was written still
    // means "don't change anything" — the user asked for this turn to have no effect.
    if (controller.signal.aborted) {
      log.info('chat regeneration aborted before the variant was written', { userId, chatId, messageId });
      return finishWithError(turnWriter, res, { status: 499, aborted: true, message: 'stopped', frameMessage: 'Stopped' });
    }

    let message: StoredChatMessage | undefined;
    try {
      message = await deps.chats.recordSwipe(userId, chatId, messageId, reply, reasoning, usedTools);
    } catch (err) {
      log.error(`failed to store the regenerated variant for chat ${chatId}`, err);
      return finishWithError(turnWriter, res, failureInfo(err));
    }
    if (!message) {
      // The row vanished between the read above and the write (deleted concurrently). No variant
      // exists, so this must not look like success. Not persisted, so no focus write either.
      log.error('regeneration could not find the message to attach the variant to', { userId, chatId, messageId });
      return finishWithError(turnWriter, res, failureInfo(new Error('message not found')));
    }
    log.info('chat regeneration stored a new variant', {
      userId,
      chatId,
      messageId,
      swipes: message.swipes,
    });

    // Canvas: same rule as a fresh turn — only when this turn actually touched a note, and only
    // after the variant is saved. Ancillary, so a failure is logged, never fatal.
    if (focusedNoteId !== undefined) {
      try {
        await deps.chats.updateChat(userId, chatId, { canvasNoteId: focusedNoteId });
      } catch (err) {
        log.error('failed to persist the canvas focus after a regeneration — the variant is already saved', err);
      }
    }

    if (turnWriter) {
      // Every delta already reached the client live; re-sending the reply would show it twice.
      turnWriter.finish();
      return { streamed: true };
    }
    return { status: 200, body: { message } };
  } catch (err) {
    // Setup work outside the provider call (the memory/system-prompt reads, the writer's own
    // first frame). Same rule as every other path: a started SSE response is always terminated.
    log.error(`unexpected error while regenerating chat ${chatId}`, err);
    const message = err instanceof Error ? err.message : String(err);
    if (writer?.started) {
      writer.error({ aborted: false, message });
      return { streamed: true };
    }
    if (!res.destroyed && !res.writableEnded) {
      return { status: 500, body: { error: message } };
    }
    return { streamed: true };
  } finally {
    res.off('close', onClose);
    unregisterTurnAbort(chatId, controller);
  }
}

/** The one place a regeneration ends without a variant. Before any frame is written a JSON status
 *  is still possible (499 for a Stop, 500 for a failure); after that the SSE error frame is the only
 *  way left to say it, and `aborted` is what tells the client which of the two happened. */
function finishWithError(
  writer: ChatCompletionStream | undefined,
  res: ServerResponse,
  info: { status: number; aborted: boolean; message: string; frameMessage?: string },
): RegenerateResult {
  if (writer?.started) {
    writer.error({ aborted: info.aborted, message: info.frameMessage ?? info.message });
    return { streamed: true };
  }
  if (!res.destroyed && !res.writableEnded) {
    return { status: info.status, body: { error: info.message } };
  }
  return { streamed: true };
}
