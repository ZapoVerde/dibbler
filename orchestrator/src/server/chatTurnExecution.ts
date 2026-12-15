/**
 * @file orchestrator/src/server/chatTurnExecution.ts
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — one durable chat turn, from stored intent to persisted reply
 * @description
 * The transport-free body of a chat turn. Before durable turns existed this sequence lived inline
 * in httpServer.ts's handleChatCompletions, wrapped around a live ServerResponse; it is extracted
 * here so the worker that owns a turn and the (still supported) synchronous path run exactly the
 * same preparation, provider call, persistence and titling, and differ only in where the deltas go.
 *
 * It writes no HTTP response and imports no `node:http`. Its only outbound channel is the
 * `TurnStream` it is given, which the caller wires either to an SSE response or to the live
 * projection (orchestrator/turnLiveProjection.ts).
 *
 * History is never accepted from the caller. It is re-read from chat_messages, which is the point:
 * a client that reconnects after a long absence reattaches to *this* turn, not to a stale copy of
 * the conversation it was holding when it left. The only thing carried over from the request is
 * the new user message (already persisted at acceptance), plus the per-turn attachments and image
 * bytes, which exist nowhere else by design (util/attachmentContext.ts).
 *
 * Ordering is the invariant the synchronous path established and this one preserves:
 *
 *   1. the user row is on disk before the model is called — done by the accepting route, before
 *      this function is ever reached, so a process that dies mid-turn still leaves a recoverable
 *      transcript;
 *   2. the assistant row is written only after the provider returned;
 *   3. title and canvas focus are ancillary — each caught on its own, because a naming hiccup must
 *      never turn a saved reply into a failed turn.
 *
 * A Stop (or any abort) throws, and writes nothing. The coordinator turns that into a 'stopped'
 * settlement; the caller-side invariant is that an aborted turn leaves exactly the user row.
 *
 * @api-declaration
 * executeChatTurn(deps, userId, chatId, taskId, payload, stream, signal) — the reply text, its
 *   reasoning and the assistant row's id; throws on provider failure and on abort (the caller
 *   distinguishes them by `name === 'AbortError'`).
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, LLM, the caller's stream callbacks)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM]
 */

import { log } from '../io/logger.js';
import type { ChatSessionStore, StoredChatMessage } from '../io/chatSessions.js';
import type { LlmMessage } from '../io/llm/types.js';
import { generateChatTitle } from '../io/llm/generateChatTitle.js';
import { runWithCallContext } from '../io/llm/callContext.js';
import { runTurn } from '../orchestrator/loop.js';
import type { TurnStream } from '../orchestrator/streamingTurn.js';
import type { PostgresClient } from '../io/postgres.js';
import { appendAttachmentsToLatestUserMessage, attachTurnImages } from '../util/attachmentContext.js';
import { attachStoredImages } from '../io/chatImages.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import { prepareChatTurn, resolveTurnLlm, type ChatTurnPreparationDeps } from './chatTurnPreparation.js';
import { storedMessageToLlmMessage } from './chatTurnMessages.js';
import {
  isFirstAssistantReply,
  latestUserMessage as findLatestUserMessage,
  persistAssistantReply,
} from './chatTurnPersistence.js';
import type { IncomingAttachment, IncomingImage } from './openai.js';

export interface ChatTurnExecutionDeps extends ChatTurnPreparationDeps {
  chats: ChatSessionStore;
  /** Needed only to re-run turn preparation through the same store the route uses. */
  db: PostgresClient;
  /** Where chat attachments live (io/chatImages.ts). Undefined turns replay off, same as the
   *  synchronous path: the current turn's bytes still go to the model, nothing older does. */
  chatImageStore?: ImageStore;
}

/** The per-turn payload that exists nowhere but the accepted request row. */
export interface ChatTurnPayload {
  attachments?: IncomingAttachment[];
  images?: IncomingImage[];
  model?: string;
}

export interface ChatTurnResult {
  reply: string;
  reasoning?: string;
  /** The assistant row's id, so a caller can point at what this turn produced. */
  assistantMessageId?: string;
}

export async function executeChatTurn(
  deps: ChatTurnExecutionDeps,
  userId: string,
  chatId: string,
  taskId: string,
  payload: ChatTurnPayload,
  stream: TurnStream | undefined,
  signal: AbortSignal,
): Promise<ChatTurnResult> {
  const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
  if (!detail) throw new Error('chat disappeared before the turn could run');

  const sessionParams = detail.session.params;
  const storedMessages = detail.messages.slice();
  // The wire shape the model sees. Stored rows are already the canonical transcript; attachments
  // and images are per-turn only and are spliced onto the *last user message*, which is the one
  // this turn is answering.
  let messagesForLlm: LlmMessage[] = storedMessages.map(storedMessageToLlmMessage);

  const { turnLlm, turnDefaultModel, supportsVision, reasoningHistory } = await resolveTurnLlm(
    deps,
    sessionParams,
    chatId,
  );

  // Replay images from earlier turns (io/chatImages.ts) before this turn's own bytes go on. The
  // accepting route persisted this turn's user row *before* this function ran, so the last stored
  // message is the one being answered — its attachment arrives through `payload.images`, and
  // replaying it here as well would send the same bytes twice. Everything older is exactly what
  // replay exists for: without it the model would be blind to a photo one turn later.
  if (deps.chatImageStore) {
    const earlier =
      payload.images?.length && storedMessages.at(-1)?.role === 'user'
        ? storedMessages.slice(0, -1)
        : storedMessages;
    messagesForLlm = await attachStoredImages(
      { db: deps.db, store: deps.chatImageStore },
      { userId, chatId },
      messagesForLlm,
      earlier,
      supportsVision,
    );
  }

  // This turn's own images. The modality decision is attachTurnImages's, not a hard failure: a
  // text-only connection gets a note naming read_image instead of a 422, the same softening the
  // synchronous path makes (principles.md §2/§11 — no silent drop, no guessing).
  if (payload.images?.length) {
    messagesForLlm = attachTurnImages(messagesForLlm, payload.images, supportsVision);
  }
  if (payload.attachments?.length) {
    messagesForLlm = appendAttachmentsToLatestUserMessage(messagesForLlm, payload.attachments);
  }

  const prepared = await prepareChatTurn({
    deps,
    userId,
    chatId,
    sessionParams,
    toolNames: detail.session.toolNames,
    messagesForLlm,
    turnLlm,
    turnDefaultModel,
    reasoningHistory,
    modelOverride: payload.model,
    promptStackId: detail.session.promptStackId,
  });

  let reply: string;
  let reasoning: string | undefined;
  let usedTools = false;
  let focusedNoteId: string | null | undefined;
  try {
    ({ content: reply, reasoning, usedTools, focusedNoteId } = await runTurn({
      userId,
      taskId,
      // The persisted chat this turn belongs to, distinct from taskId: a tool that records
      // something against the conversation (analyze_data's artifact row) needs the chat, and for a
      // durable turn taskId happens to be the chat id today but is not guaranteed to stay that way.
      chatId,
      messages: prepared.messagesForLlm,
      systemPrompt: prepared.systemPrompt,
      model: prepared.model,
      sampling: {
        temperature: sessionParams.temperature,
        topP: sessionParams.top_p,
        maxTokens: sessionParams.max_tokens,
      },
      llm: turnLlm,
      db: deps.db,
      tools: prepared.sessionTools,
      signal,
      stream,
    }));
  } catch (err) {
    // An abort is a decision and is left for the caller to classify; anything else is logged as
    // the failure it is before it propagates.
    if (!isAbortError(err)) log.error(`chat turn failed for user ${userId}`, err);
    throw err;
  }

  await persistAssistantReply(deps.chats, userId, chatId, reply, reasoning, usedTools);

  // Canvas: only when this turn actually touched a note (a tool's own focusHint said so) —
  // omitted entirely otherwise, so an unrelated turn never clears or overwrites the chat's
  // existing canvas focus (updateChat treats "not present" as "leave alone").
  if (focusedNoteId !== undefined) {
    try {
      await deps.chats.updateChat(userId, chatId, { canvasNoteId: focusedNoteId });
    } catch (err) {
      log.error('failed to persist the canvas focus — the reply is already saved', err);
    }
  }

  // Ancillary: a naming hiccup must never turn a saved reply into a failed turn. Keyed off "this
  // is the first assistant reply", not "the chat was empty", so a failed first turn that left only
  // its user row still gets named by the retry.
  await maybeTitleChat(deps, userId, chatId, chatId, storedMessages, reply, turnLlm);

  return { reply, ...(reasoning !== undefined ? { reasoning } : {}) };
}

/** Standalone so the failure modes stay visibly contained. Each is caught on its own; neither can
 *  affect the other, and neither can fail the turn. */
async function maybeTitleChat(
  deps: ChatTurnExecutionDeps,
  userId: string,
  chatId: string,
  taskId: string,
  storedMessages: StoredChatMessage[],
  reply: string,
  turnLlm: Parameters<typeof generateChatTitle>[0],
): Promise<void> {
  const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
  if (!detail || detail.session.title !== 'New chat') return;
  const latestUser = findLatestUserMessage(
    storedMessages.map((message) => ({ role: message.role, content: message.content })),
  );
  if (!latestUser || !isFirstAssistantReply(storedMessages)) return;

  try {
    let title: string;
    try {
      title = await runWithCallContext({ taskId, kind: 'system', userId }, () =>
        generateChatTitle(turnLlm, latestUser.content, reply),
      );
    } catch (err) {
      log.error('generateChatTitle failed, falling back to a truncated title', err);
      title = latestUser.content.slice(0, 60);
    }
    await deps.chats.updateChat(userId, chatId, { title });
  } catch (err) {
    log.error('failed to persist the generated chat title — the reply is already saved', err);
  }
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}
