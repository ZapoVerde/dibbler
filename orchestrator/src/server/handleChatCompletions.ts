/**
 * @file orchestrator/src/server/handleChatCompletions.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — one synchronous chat turn, start to finish
 * @description
 * POST /v1/chat/completions: the lane Open WebUI and any other OpenAI-shaped caller talks to. It
 * is deliberately kept *synchronous* — acceptance is the turn itself, and closing the connection
 * aborts it — because that is the contract an OpenAI-compatible client expects. The durable lane
 * (server/handleChatTurns.ts) is the opposite shape and exists for callers that need to survive a
 * suspended page.
 *
 * This module is the sequence only. The three bulky pieces around it live next door:
 *
 *   * chatTurnRequest.ts — authenticate, read the body, shape the history
 *   * chatTurnSetup.ts — session snapshot, connection, image replay, abort controller
 *   * chatTurnFinalize.ts — assistant reply, title, canvas focus
 *
 * What is left here is the ordering, and every step of it is load-bearing:
 *
 *   User first, model second. The user row is on disk before any provider call, so a failed or
 *   interrupted turn leaves a recoverable transcript, and a resend of the same content is
 *   recognized rather than written twice. If that write fails there is no point spending a model
 *   call on a turn that cannot be recorded.
 *
 *   One AbortController per request. A persisted turn registers it under its chat id — that is
 *   the handle POST /v1/chat/abort and GET /v1/chat/status use — and a closed connection aborts
 *   it, so a dropped tab stops paying for a turn nobody will read. runTurn is handed this signal,
 *   so it does not register a second controller of its own.
 *
 *   A started SSE response is always terminated. Every catch below checks the writer's `started`
 *   flag: before headers a JSON status is still possible, after them only the error frame plus
 *   [DONE] is. A client is never left holding an open socket.
 *
 * Error discipline: a Stop is 499 (or an aborted error frame), never a 500 a frontend would
 * render as a provider problem. A provider failure is surfaced with its own message rather than
 * falling through to the server's generic handler, so it is diagnosable from the chat itself.
 *
 * @api-declaration
 * handleChatCompletions(req, res, deps) — one turn. Returns after the response is written; never
 *   throws for a handled failure.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, LLM, outbound HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM, inbound/outbound HTTP]
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { ChatSessionStore } from '../io/chatSessions.js';
import type { LlmProvider } from '../io/llm/types.js';
import { log } from '../io/logger.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { createChatCompletionStream, type ChatCompletionStream } from './chatCompletionStream.js';
import { prepareChatTurn, type ChatTurnPreparationDeps } from './chatTurnPreparation.js';
import { persistUserMessageBeforeTurn } from './chatTurnPersistence.js';
import { parseChatTurnRequest } from './chatTurnRequest.js';
import { prepareSyncChatTurn } from './chatTurnSetup.js';
import { finalizeSyncChatTurn } from './chatTurnFinalize.js';
import { runTurn } from '../orchestrator/loop.js';
import type { TurnStream } from '../orchestrator/streamingTurn.js';
import { isAbortError, unregisterTurnAbort } from '../orchestrator/turnAbort.js';
import { sendJson } from './httpUtils.js';
import { buildChatCompletion } from './openai.js';

export interface ChatCompletionDeps extends ChatTurnPreparationDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  chats: ChatSessionStore;
  /** Where chat attachments are kept (db/migrations/0082_chat_message_images.sql). Undefined turns
   *  the whole feature off: images are still sent for the current turn but not persisted or
   *  replayed. */
  chatImageStore?: ImageStore;
  /** The live provider façade — resolveTurnLlm uses it for the no-override path and for a caller
   *  that has no connection registry. Every call resolves the active row and key itself. */
  llm: LlmProvider;
}

export async function handleChatCompletions(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ChatCompletionDeps,
): Promise<void> {
  const { db, chats } = deps;

  const parsed = await parseChatTurnRequest(req, res, deps);
  if (!parsed) return;
  const { userId, body, messages, messagesForLlm } = parsed;

  const turn = await prepareSyncChatTurn({ deps, res, userId, body, messages, messagesForLlm });
  if (!turn) return;

  const { controller } = turn;

  // A closed connection before the response ended means the caller is gone: stop paying for a turn
  // nobody will read. After a normal end writableEnded is already true, so this cannot fire for
  // one. The listener is removed again in the finally below so a keep-alive socket's later close
  // can never abort a controller that outlived its request.
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);

  // Declared outside the try so the outer catch can still terminate a stream that had already
  // started when something unexpected happened; assigned inside once the request is known to
  // stream at all.
  let writer: ChatCompletionStream | undefined;

  try {
    // User first, model second: the row is on disk before any provider call, so a failed or
    // interrupted turn leaves a recoverable transcript (a resend of the same content is recognized
    // below and doesn't double-write it). If this write fails there is no point spending a model
    // call on a turn that can't be recorded — fail it here instead.
    if (body.chat_id && turn.latestUserMessage) {
      try {
        const appended = await persistUserMessageBeforeTurn(
          chats,
          userId,
          body.chat_id,
          turn.storedMessages,
          turn.latestUserMessage,
          turn.userThumbnails,
          // Full-resolution originals, written in the same transaction as the message. This is
          // what makes them replayable on the next turn (io/chatImages.ts) instead of existing
          // only inside this request.
          (body.images ?? []).map(({ mimeType, base64 }) => ({ mimeType, base64 })),
        );
        if (appended) {
          log.info('chat turn: user message persisted before the model call', { userId, chatId: body.chat_id });
        } else {
          log.info('chat turn: user message already persisted (retry/rerun), not inserting a duplicate', {
            userId,
            chatId: body.chat_id,
          });
        }
      } catch (err) {
        log.error(`failed to persist the user message for chat ${body.chat_id} — not calling the model`, err);
        sendJson(res, 500, { error: 'failed to persist the user message' });
        return;
      }
    }

    // Everything the turn needs from the chat's own params — the filtered tool registry, the
    // system prompt (date context + memory), the live-window-trimmed history, and the model label
    // — is assembled in one shared place (chatTurnPreparation.ts), so a regenerated reply runs
    // through exactly the same preparation as a fresh turn. Kept here, after the user write and
    // after the vision gate in chatTurnSetup, so neither ordering changes: the row is on disk
    // before the model can be called, and a rejected image never reaches persistence.
    const prepared = await prepareChatTurn({
      deps,
      userId,
      chatId: body.chat_id,
      sessionParams: turn.sessionParams,
      toolNames: turn.sessionToolNames,
      messagesForLlm: turn.messagesForLlm,
      turnLlm: turn.turnLlm,
      turnDefaultModel: turn.turnDefaultModel,
      reasoningHistory: turn.reasoningHistory,
      modelOverride: body.model,
      promptStackId: turn.sessionPromptStackId,
    });

    // Live delivery, only when asked for. The writer is the only thing that may touch the response
    // from here on (chatCompletionStream.ts owns headers/id/safe writes), and its `started` flag is
    // what tells every catch below whether a JSON status is still possible.
    const turnWriter =
      body.stream === true ? createChatCompletionStream({ res, model: prepared.echoedModel }) : undefined;
    writer = turnWriter;
    // Deltas that arrive after a Stop are dropped rather than shown: the turn is already being
    // unwound, and provider buffers can flush one last fragment after the abort. onDiscard is left
    // alone — it only fires from a round that completed, and writing it is a no-op once closed.
    const stream: TurnStream | undefined = turnWriter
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
        // A stateless request (no chat_id — Open WebUI's traffic, or any caller not using Dibbler's
        // own persisted-session frontend) still needs a task id for principles.md §14: a fresh
        // one per turn is fine there, since kind stays 'chat' (never capped, only metered) and
        // nothing needs it to be stable across calls the way an agent_routine's job_id must be.
        taskId: body.chat_id ?? randomUUID(),
        chatId: body.chat_id,
        messages: prepared.messagesForLlm,
        systemPrompt: prepared.systemPrompt,
        model: prepared.model,
        sampling: {
          temperature: turn.sessionParams.temperature,
          topP: turn.sessionParams.top_p,
          maxTokens: turn.sessionParams.max_tokens,
        },
        llm: turn.turnLlm,
        db,
        tools: prepared.sessionTools,
        signal: controller.signal,
        stream,
      }));
    } catch (err) {
      if (isAbortError(err)) {
        // A Stop button or a dropped client is a decision, not a failure: logged as one
        // (principles.md §11) and reported as such, never as a 500 a frontend would render as a
        // provider problem. No assistant row and no title are written — the user row persisted
        // above is the whole recoverable state, so resending the same content is a clean retry.
        log.info('chat turn stopped before it produced a reply', { userId, chatId: body.chat_id });
        if (turnWriter?.started) {
          turnWriter.error({ aborted: true, message: 'Stopped' });
        } else if (!res.destroyed && !res.writableEnded) {
          // 499 (client closed request) is the honest code for "the caller asked this to stop".
          sendJson(res, 499, { error: 'stopped' });
        }
        return;
      }
      // Surfaced to the client rather than falling through to startHttpServer's generic top-level
      // catch (bare "internal error") — a provider quirk (truncated tool-call JSON, a malformed
      // upstream response) should be diagnosable from the chat itself, not just the server log.
      log.error(`runTurn failed for user ${userId}`, err);
      const message = err instanceof Error ? err.message : String(err);
      if (turnWriter?.started) {
        turnWriter.error({ aborted: false, message });
      } else if (!res.destroyed && !res.writableEnded) {
        sendJson(res, 500, { error: message });
      }
      return;
    }

    if (body.chat_id) {
      // The reply is saved first; only then may the title and canvas focus be attempted. On a DB
      // failure here the stream still needs a terminator (no socket left open) and neither
      // ancillary write runs — there is no saved reply for them to describe.
      const outcome = await finalizeSyncChatTurn({
        chats,
        userId,
        chatId: body.chat_id,
        reply,
        reasoning,
        usedTools,
        storedMessages: turn.storedMessages,
        sessionTitle: turn.sessionTitle,
        latestUserMessage: turn.latestUserMessage,
        turnLlm: turn.turnLlm,
        focusedNoteId,
      });
      if (!outcome.persisted) {
        if (turnWriter?.started) {
          turnWriter.error({ aborted: false, message: outcome.message });
        } else if (!res.destroyed && !res.writableEnded) {
          sendJson(res, 500, { error: outcome.message });
        }
        return;
      }
    }

    if (turnWriter) {
      // Every delta already reached the client live. Deliberately not re-sending the full reply
      // here — a client that renders both would show the answer twice.
      turnWriter.finish();
      return;
    }

    sendJson(res, 200, buildChatCompletion(prepared.echoedModel, reply));
  } catch (err) {
    // Outer safety net for everything above that isn't one of the handled paths (the user write,
    // runTurn and the assistant write each catch their own): setup work between the controller and
    // the reply, or anything else unexpected. The one rule it enforces is that a started SSE
    // response is always terminated — writer.error ends with [DONE], so a client is never left
    // holding an open socket that will never finish.
    log.error(`unexpected error while completing the chat turn for user ${userId}`, err);
    const message = err instanceof Error ? err.message : String(err);
    if (writer?.started) {
      writer.error({ aborted: false, message });
    } else if (!res.destroyed && !res.writableEnded) {
      sendJson(res, 500, { error: message });
    }
  } finally {
    res.off('close', onClose);
    // Only a persisted turn registered anything; a stateless request's controller never entered
    // turnAbort.ts's map, so there is nothing to unregister. Runs on every exit path above.
    if (body.chat_id) unregisterTurnAbort(body.chat_id, controller);
  }
}
