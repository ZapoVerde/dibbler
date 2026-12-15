/**
 * @file orchestrator/src/server/chatTurnFinalize.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the writes that follow a successful synchronous chat turn
 * @description
 * After runTurn answers, a persisted chat still needs three things written, and all three are
 * ancillary in the same way: the reply is already delivered, so none of them may turn a good
 * answer into a failed request. Each catches and logs on its own (principles.md §11) and none
 * throws.
 *
 *   1. **The assistant reply.** On a DB failure the caller still needs the stream terminated and
 *      the title/canvas writes skipped — there is no saved reply for them to describe — so this
 *      returns a boolean instead of swallowing the failure.
 *   2. **The title.** The session's first assistant reply names it, once; Dibbler never retitles
 *      a chat afterwards. Keyed off the *pre-turn* history having no assistant row rather than off
 *      the session being empty: a failed first turn leaves its user row behind, and the retry that
 *      succeeds must still title the chat. A naming hiccup falls back to a truncated prompt.
 *   3. **The canvas focus.** Written only when this turn actually touched a note (a tool's own
 *      focusHint said so). Omitted entirely otherwise, so an unrelated turn never clears a chat's
 *      existing focus — updateChat's dynamic patch treats "not present" as "leave alone".
 *
 * The title call goes through runWithCallContext because the usage gate (principles.md §14)
 * refuses a call without one; kind 'system' and the chat id as task id are the same shape
 * generateChatTitle has always used here.
 *
 * @api-declaration
 * finalizeSyncChatTurn(args) — { persisted: true } once the reply is saved, or
 *   { persisted: false, message } when it was not (the caller must then terminate the response and
 *   skip title/canvas).
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres writes, one LLM title call)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM]
 */

import type { ChatSessionStore, StoredChatMessage } from '../io/chatSessions.js';
import { generateChatTitle } from '../io/llm/generateChatTitle.js';
import { runWithCallContext } from '../io/llm/callContext.js';
import type { LlmMessage, LlmProvider } from '../io/llm/types.js';
import { log } from '../io/logger.js';
import { isFirstAssistantReply, persistAssistantReply } from './chatTurnPersistence.js';

export interface FinalizeSyncChatTurnArgs {
  chats: ChatSessionStore;
  userId: string;
  chatId: string;
  reply: string;
  reasoning: string | undefined;
  /** Whether the turn called at least one tool — persisted for reasoning replay policy. */
  usedTools: boolean;
  /** The pre-turn history — the title rule judges against this, never the live rows. */
  storedMessages: StoredChatMessage[];
  sessionTitle: string | undefined;
  latestUserMessage: LlmMessage | undefined;
  /** The provider the turn itself used — a title is one tiny forced-schema call, not worth a
   *  separate cheap-model concept. */
  turnLlm: LlmProvider;
  /** Undefined when the turn touched no note; null explicitly clears the canvas focus. */
  focusedNoteId: string | null | undefined;
}

export async function finalizeSyncChatTurn({
  chats,
  userId,
  chatId,
  reply,
  reasoning,
  usedTools,
  storedMessages,
  sessionTitle,
  latestUserMessage,
  turnLlm,
  focusedNoteId,
}: FinalizeSyncChatTurnArgs): Promise<{ persisted: true } | { persisted: false; message: string }> {
  // Only the assistant reply here — the user row was written before runTurn, so a failure above
  // this point leaves exactly the user row behind.
  try {
    await persistAssistantReply(chats, userId, chatId, reply, reasoning, usedTools);
  } catch (err) {
    log.error('failed to persist the assistant reply — it will not appear in the chat history', err);
    return { persisted: false, message: err instanceof Error ? err.message : String(err) };
  }

  if (sessionTitle === 'New chat' && latestUserMessage && isFirstAssistantReply(storedMessages)) {
    try {
      let title: string;
      try {
        title = await runWithCallContext({ taskId: chatId, kind: 'system', userId }, () =>
          generateChatTitle(turnLlm, latestUserMessage.content, reply),
        );
      } catch (err) {
        log.error('generateChatTitle failed, falling back to a truncated title', err);
        title = latestUserMessage.content.slice(0, 60);
      }
      await chats.updateChat(userId, chatId, { title });
    } catch (err) {
      log.error('failed to persist the generated chat title — the reply is already saved', err);
    }
  }

  if (focusedNoteId !== undefined) {
    try {
      await chats.updateChat(userId, chatId, { canvasNoteId: focusedNoteId });
    } catch (err) {
      log.error('failed to persist the canvas focus — the reply is already saved', err);
    }
  }

  return { persisted: true };
}
