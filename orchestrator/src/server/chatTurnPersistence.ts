/**
 * @file orchestrator/src/server/chatTurnPersistence.ts
 * @stamp 2026-10-21
 * @architectural-role Orchestrator — persistence ordering for one persisted-chat turn
 * @description
 * Sequences the two chat_messages writes a turn makes: the user message before the model call,
 * the assistant reply only after it has succeeded. Extracted from httpServer.ts's
 * handleChatCompletions because that file is already past its size budget and because the SSE /
 * abort block needs the exact same ordering at the same seam — one place to get it right.
 *
 * The user-first rule is what makes a failed turn recoverable. If the provider throws, the user's
 * message is already on disk and no assistant row exists; the client can resend the same content
 * and the turn simply retries. That resend must not insert a second user row, so the dedupe is
 * content-based and deliberately narrow: only the *last* persisted message counts, and only when
 * it is a user row whose content is exactly the incoming one. A rerun (the assistant reply was
 * truncated, the user row survives) lands on that same case. An edit resend truncates *from* the
 * user row being edited, so the last persisted message is the previous assistant row — not a
 * match — and the edited user row is inserted as a genuinely new turn.
 *
 * This module owns no state and interprets nothing: it receives the pre-turn history the caller
 * already loaded, the request's latest user message, and the turn's reply. It never reads
 * transcript content for meaning, only for the one exact-equality dedupe above.
 *
 * @api-declaration
 * latestUserMessage(messages) — the last role:'user' entry, or undefined
 * turnThumbnails(images) — the optional image previews to persist with a new user row
 * userMessageAlreadyStored(stored, latest) — the retry/rerun dedupe (exact content match)
 * persistUserMessageBeforeTurn(chats, userId, chatId, stored, latest, thumbnails) — appends the
 *   user row unless it is already the last stored message; returns true when it inserted one.
 *   `stored` must be the caller's pre-turn snapshot, since this writes through the same store.
 * persistAssistantReply(chats, userId, chatId, reply, reasoning, usedTools) — appends the
 *   assistant row, carrying provider reasoning and the turn's tool-use marker separately from
 *   content
 * isFirstAssistantReply(stored) — true when the pre-turn history has no assistant row at all
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the ChatSessionStore it is given)
 *     state_ownership: []
 *     external_io:     [Postgres, through io/chatSessions.ts]
 */

import type { ChatSessionStore, StoredChatMessage } from '../io/chatSessions.js';
import type { LlmMessage } from '../io/llm/types.js';
import type { IncomingImage } from './openai.js';

export function latestUserMessage(messages: readonly LlmMessage[]): LlmMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === 'user') return message;
  }
  return undefined;
}

/** Only the optional previews are persisted by this helper — the caller passes full-resolution
 *  originals separately when it wants them kept (io/chatImages.ts). An image without a thumbnail
 *  contributes nothing here. */
export function turnThumbnails(images: readonly IncomingImage[] | undefined): { mimeType: string; bytes: Buffer }[] {
  return (images ?? []).flatMap((image) =>
    image.thumbnail
      ? [{ mimeType: image.thumbnail.mimeType, bytes: Buffer.from(image.thumbnail.base64, 'base64') }]
      : [],
  );
}

/** The retry/rerun case: the last persisted row is already this exact user message (a turn that
 *  failed after persisting it, or a rerun that truncated only the assistant reply). Treat it as
 *  accounted for instead of inserting a duplicate. */
export function userMessageAlreadyStored(
  stored: readonly StoredChatMessage[],
  latest: LlmMessage | undefined,
): boolean {
  const last = stored[stored.length - 1];
  return Boolean(latest && last && last.role === 'user' && last.content === latest.content);
}

export async function persistUserMessageBeforeTurn(
  chats: ChatSessionStore,
  userId: string,
  chatId: string,
  stored: readonly StoredChatMessage[],
  latest: LlmMessage | undefined,
  thumbnails: { mimeType: string; bytes: Buffer }[],
  images: { mimeType: string; base64: string }[] = [],
): Promise<boolean> {
  if (!latest || userMessageAlreadyStored(stored, latest)) return false;
  await chats.appendMessages(userId, chatId, [{
    role: 'user',
    content: latest.content,
    thumbnails,
    // Full-resolution originals travel with the row and land in the same transaction
    // (io/chatSessions.ts's appendMessages -> io/chatImages.ts), so the transcript can never
    // reference an attachment that failed to write.
    ...(images.length ? { images } : {}),
  }]);
  return true;
}

export async function persistAssistantReply(
  chats: ChatSessionStore,
  userId: string,
  chatId: string,
  reply: string,
  reasoning: string | undefined,
  usedTools: boolean,
): Promise<void> {
  await chats.appendMessages(userId, chatId, [{ role: 'assistant', content: reply, reasoning, usedTools }]);
}

/** Title generation is keyed off "this is the session's first assistant reply", not "the session
 *  was empty before this request": a failed first turn leaves the user row behind, and the
 *  successful retry must still name the chat. */
export function isFirstAssistantReply(stored: readonly StoredChatMessage[]): boolean {
  return !stored.some((m) => m.role === 'assistant');
}
