/**
 * @file orchestrator/src/server/chatTurnSetup.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — everything a synchronous chat turn needs before the model call
 * @description
 * The pre-flight for POST /v1/chat/completions, extracted so the turn sequence in
 * handleChatCompletions.ts reads as a sequence rather than as five pages of setup. Three concerns,
 * in the order they must happen:
 *
 *   1. **Session snapshot.** For a persisted chat, read its params plus a *snapshot* of its
 *      history. The snapshot is what the retry dedupe and "is this the first assistant reply" are
 *      judged against, so it must describe the pre-turn state — a turn appends rows while this
 *      handler runs.
 *   2. **Connection, then images.** Resolve which provider this turn runs through
 *      (chatTurnPreparation.ts owns the per-chat-override rules), *then* replay stored images and
 *      attach this turn's own. That order is not cosmetic: the connection's `supportsVision` is
 *      what decides whether stored bytes can be replayed at all.
 *   3. **The abort controller.** One per request, created before the user write and registered
 *      under the chat id. That registration is the handle POST /v1/chat/abort and
 *      GET /v1/chat/status use. A stateless request keeps its controller private, so a dropped
 *      connection still cancels the provider call.
 *
 * Images are never silently dropped (principles.md §2/§11): a vision-capable connection gets
 * the bytes; a text-only one gets a note naming `read_image` instead of a hard failure, because
 * read_image reads through the *Vision* connection and still works. This turn's own bytes are
 * deliberately outside the replay budget — the user just attached them, they are the reason the
 * turn exists.
 *
 * @api-declaration
 * prepareSyncChatTurn({ deps, userId, body, messages, messagesForLlm }) — undefined when it
 *   already answered 404 for an unknown chat_id; otherwise the resolved state plus the controller
 *   the caller owns for the rest of the turn.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, may write a 404 response)
 *     state_ownership: []
 *     external_io:     [Postgres, the connection registry]
 */

import type { ServerResponse } from 'node:http';
import { attachStoredImages } from '../io/chatImages.js';
import type { ChatParams, ChatSessionStore, StoredChatMessage } from '../io/chatSessions.js';
import type { LlmMessage } from '../io/llm/types.js';
import type { ChatCompletionRequestBody } from './openai.js';
import {
  resolveTurnLlm,
  type ChatTurnPreparationDeps,
  type ResolvedTurnLlm,
} from './chatTurnPreparation.js';
import {
  latestUserMessage as findLatestUserMessage,
  turnThumbnails,
} from './chatTurnPersistence.js';
import { registerTurnAbort } from '../orchestrator/turnAbort.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import { attachTurnImages } from '../util/attachmentContext.js';
import { sendJson } from './httpUtils.js';

export interface ChatTurnSetupDeps extends ChatTurnPreparationDeps {
  /** The persisted-chat store — read for the session snapshot. */
  chats: ChatSessionStore;
  /** Where chat attachments are kept. Undefined turns replay off, which is the correct
   *  degradation for a caller that never wired one. */
  chatImageStore?: ImageStore;
}

export interface ChatTurnSetupArgs {
  deps: ChatTurnSetupDeps;
  /** Only used to answer 404 for an unknown chat_id. */
  res: ServerResponse;
  userId: string;
  body: ChatCompletionRequestBody;
  /** The role-filtered history as sent — what gets persisted, never the attachment-spliced copy. */
  messages: LlmMessage[];
  /** The attachment-spliced history to start from. */
  messagesForLlm: LlmMessage[];
}

export interface PreparedSyncChatTurn extends ResolvedTurnLlm {
  sessionParams: ChatParams;
  sessionToolNames: string[] | null;
  sessionPromptStackId: string | null;
  sessionTitle: string | undefined;
  /** Pre-turn history — the baseline the dedupe and "first reply" rule judge against. */
  storedMessages: StoredChatMessage[];
  latestUserMessage: LlmMessage | undefined;
  userThumbnails: { mimeType: string; bytes: Buffer }[];
  /** History with stored images replayed and this turn's images attached. */
  messagesForLlm: LlmMessage[];
  /** Registered under the chat id for a persisted turn; private to this request otherwise. */
  controller: AbortController;
}

export async function prepareSyncChatTurn({
  deps,
  res,
  userId,
  body,
  messages,
  messagesForLlm: initialMessages,
}: ChatTurnSetupArgs): Promise<PreparedSyncChatTurn | undefined> {
  const { db, chats } = deps;

  // Persisted-session path (Dibbler's own frontend): chat_id ties this turn to a chat_sessions
  // row — its params/tool allow-list apply and the exchange is stored after the turn resolves.
  // No chat_id (Open WebUI's traffic) keeps the original fully stateless behavior.
  let sessionParams: ChatParams = {};
  let sessionToolNames: string[] | null = null;
  let sessionPromptStackId: string | null = null;
  let sessionTitle: string | undefined;
  let storedMessages: StoredChatMessage[] = [];
  let latestUserMessage: LlmMessage | undefined;
  let userThumbnails: { mimeType: string; bytes: Buffer }[] = [];

  if (body.chat_id) {
    // Thumbnails aren't needed to run a turn (only params/history here) — skip the extra query.
    const detail = await chats.getChat(userId, body.chat_id, { includeThumbnails: false });
    if (!detail) {
      sendJson(res, 404, { error: 'unknown chat_id' });
      return undefined;
    }
    sessionParams = detail.session.params;
    sessionTitle = detail.session.title;
    storedMessages = detail.messages.slice();
    // From the original `messages`, never the spliced copy: attachments/vision bytes are per-turn
    // only and must not end up as the persisted text.
    latestUserMessage = findLatestUserMessage(messages);
    userThumbnails = turnThumbnails(body.images);
    sessionToolNames = detail.session.toolNames;
    sessionPromptStackId = detail.session.promptStackId;
  }

  // A chat's own profile override (a per-chat connection picker, distinct from the deployment-wide
  // one in Settings) is resolved in chatTurnPreparation.ts, which both this handler and
  // regeneration use — see its own preamble for the per-chat-profile and fallback rules.
  const { turnLlm, turnDefaultModel, supportsVision, reasoningHistory } = await resolveTurnLlm(
    deps,
    sessionParams,
    body.chat_id,
  );

  // Replay images from earlier turns. This is the fix for "the next turn can't see it": the bytes
  // are stored (io/chatImages.ts) and re-attached here under a byte budget, so a photo stays
  // visible for its 30-day life instead of vanishing with the request that carried it. Runs after
  // the connection is resolved (its vision capability decides whether the bytes can be sent) and
  // before this turn's own images are attached below, so the two never compete for a message.
  let messagesForLlm = initialMessages;
  if (body.chat_id && deps.chatImageStore) {
    messagesForLlm = await attachStoredImages(
      { db, store: deps.chatImageStore },
      { userId, chatId: body.chat_id },
      messagesForLlm,
      storedMessages,
      supportsVision,
    );
  }

  if (body.images?.length) {
    messagesForLlm = attachTurnImages(messagesForLlm, body.images, supportsVision);
  }

  const controller = body.chat_id ? registerTurnAbort(body.chat_id) : new AbortController();

  return {
    turnLlm,
    turnDefaultModel,
    supportsVision,
    reasoningHistory,
    sessionParams,
    sessionToolNames,
    sessionPromptStackId,
    sessionTitle,
    storedMessages,
    latestUserMessage,
    userThumbnails,
    messagesForLlm,
    controller,
  };
}
