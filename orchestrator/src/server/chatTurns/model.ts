/**
 * @file orchestrator/src/server/chatTurns/model.ts
 * @stamp 2026-11-19
 * @architectural-role Pure Function — the chat-turn projections, request-body guard and user text
 * @description
 * Three derivations the chat-turn routes need and nothing else: what a turn looks like to a client
 * (`publicTurn` strips the store's internal columns down to the eight the UI reads), what the new
 * user message is (`userContentOf` resolves the two accepted body shapes without touching the
 * store — history is always re-read server-side), and whether an incoming accept body is the shape
 * that message needs (`parseAcceptTurnBody`).
 *
 * The accept lane used to reach `acceptTurn` through a blind cast after `readJsonBody`, so a junk
 * `attachments`/`images` value was stored as-is and failed in the worker instead of at the door.
 * parseAcceptTurnBody reuses the OpenAI lane's own field guards (../openai.ts) rather than keeping a
 * second, drifting copy — the two lanes accept the input they always did.
 *
 * `UUID` lives here as well because request_id validation is the same read of the same input;
 * routes.ts imports it rather than carrying a second copy. It is not part of the façade's surface.
 *
 * @api-declaration
 * publicTurn(turn) — the client-facing turn record (ids, status, error, timestamps)
 * userContentOf(body) — the new user message from `content`, else the last user entry of `messages`
 * parseAcceptTurnBody(value) — { body } when valid, { error } naming the first offending field
 * UUID — the request_id pattern, for routes.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure (projection of values already in hand)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatTurnRecord } from '../../io/chatTurns.js';
import type { LlmMessage } from '../../io/llm/types.js';
import {
  MAX_IMAGES_PER_TURN,
  isIncomingAttachment,
  isIncomingChatMessage,
  isIncomingImage,
} from '../openai.js';
import { latestUserMessage } from '../chatTurnPersistence.js';
import type { AcceptTurnBody } from './types.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function publicTurn(turn: ChatTurnRecord) {
  return {
    turnId: turn.turnId,
    chatId: turn.chatId,
    requestId: turn.requestId,
    status: turn.status,
    error: turn.error,
    createdAt: turn.createdAt,
    startedAt: turn.startedAt,
    finishedAt: turn.finishedAt,
  };
}

/** The new user message, from whichever shape the caller used. `messages` wins only when
 *  `content` is absent, and then only its last user entry is read. */
export function userContentOf(body: AcceptTurnBody): string | undefined {
  if (typeof body.content === 'string' && body.content.trim() !== '') return body.content;
  if (Array.isArray(body.messages)) {
    const latest = latestUserMessage(
      body.messages
        .filter((message) => typeof message?.content === 'string')
        .map((message): LlmMessage => ({ role: message.role as LlmMessage['role'], content: message.content })),
    );
    if (latest?.content.trim()) return latest.content;
  }
  return undefined;
}

/** The fields the OpenAI-shaped lane already refuses, spelled the same way here: `attachments` must
 *  be an array of extracted-Markdown entries and `images` at most MAX_IMAGES_PER_TURN of the allowed
 *  mime types, each within the base64 ceiling (thumbnail included). The field guards are exported
 *  from ../openai.ts so the two lanes cannot drift; the only local rule is the count cap, which that
 *  module keeps to itself because it is a per-turn limit rather than a per-image one.
 *
 *  chat_id/request_id/content stay acceptTurn's business: it already answers those with a 400. The
 *  scalars and the messages array are checked here only because a blind cast used to let a junk
 *  value through to userContentOf (and then into the store) instead. */
export function parseAcceptTurnBody(value: unknown): { body: AcceptTurnBody } | { error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { error: 'expected a JSON object body' };
  }
  const v = value as Record<string, unknown>;

  if (v.chat_id !== undefined && typeof v.chat_id !== 'string') {
    return { error: 'chat_id must be a string' };
  }
  if (v.request_id !== undefined && typeof v.request_id !== 'string') {
    return { error: 'request_id must be a string' };
  }
  if (v.content !== undefined && v.content !== null && typeof v.content !== 'string') {
    // null counts as absent, exactly as userContentOf already reads it — a client that sends
    // `content: null` with a usable `messages` array keeps working.
    return { error: 'content must be a string' };
  }
  if (v.model !== undefined && typeof v.model !== 'string') {
    return { error: 'model must be a string' };
  }
  if (v.messages !== undefined && !(Array.isArray(v.messages) && v.messages.every(isIncomingChatMessage))) {
    return { error: 'messages must be an array of { role, content } objects' };
  }
  if (v.attachments !== undefined && !(Array.isArray(v.attachments) && v.attachments.every(isIncomingAttachment))) {
    return { error: 'attachments must be an array of { filename, markdown } objects' };
  }
  if (v.images !== undefined) {
    if (!Array.isArray(v.images) || v.images.length > MAX_IMAGES_PER_TURN) {
      return { error: `images must be an array of at most ${MAX_IMAGES_PER_TURN} images` };
    }
    if (!v.images.every(isIncomingImage)) {
      return {
        error:
          'each image must be { mimeType: image/png | image/jpeg | image/webp | image/gif, base64 } within the size cap',
      };
    }
  }
  return { body: v as AcceptTurnBody };
}
