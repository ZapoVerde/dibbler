/**
 * @file frontend/src/views/chatViewFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — derives the chat view's display shapes from stored rows
 * @description
 * The two derivations ChatView used to define inline: mapping a persisted StoredChatMessage onto
 * the presentational DisplayMessage, and finding the new user message a turn is answering. It also
 * carries StreamingReply, the live-bubble shape those derivations feed. Kept separate from the
 * view so the turn/session owners and the presentational rows can share one definition without
 * importing each other.
 *
 * @api-declaration
 *   fromStoredMessage(message) — drops nothing, just projects the persisted row onto DisplayMessage.
 *   lastUserContent(messages) — last role === 'user' content, or '' when there is none.
 *   StreamingReply — live assistant text and observed tool steps; targetMessageId marks a
 *     swipe/regeneration target.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatStep, StoredChatMessage } from '../api/types';
import type { DisplayMessage } from '../components/chat/types';

// DisplayMessage lives in components/chat/types.ts so the presentational row does not import a
// type from this view. messageId is set only once a message round-trips through the server and
// comes back from getChat — undefined for the brief optimistic window between sending and that
// refetch landing. Copy/edit/fork/delete/swipe all need a real id (they're per-message API calls),
// so they're simply not offered on a message that doesn't have one yet.
export function fromStoredMessage(message: StoredChatMessage): DisplayMessage {
  return {
    messageId: message.messageId,
    role: message.role,
    content: message.content,
    thumbnails: message.thumbnails,
    reasoning: message.reasoning,
    swipes: message.swipes,
    activeSwipeId: message.activeSwipeId,
  };
}

/** The new user message a turn is answering — the last user entry in the history the caller built.
 *  The durable route only needs this one message; everything before it is re-read server-side from
 *  chat_messages (server/handleChatTurns.ts), so a stale browser cannot replay a transcript the
 *  server has moved past. */
export function lastUserContent(messages: DisplayMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') return messages[i]!.content;
  }
  return '';
}

/** The live assistant text of an in-flight turn. `targetMessageId` is set only when the turn is a
 *  swipe/regeneration writing over an existing row — then the row renders this text in place and no
 *  second bubble is appended. Absent for a normal send's optimistic bubble. `steps` is the observed
 *  tool-call trace so far, live-only and replaced whole with each frame. */
export interface StreamingReply {
  content: string;
  reasoning: string;
  steps?: ChatStep[];
  targetMessageId?: string;
}
