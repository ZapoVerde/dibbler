/**
 * @file orchestrator/src/server/handleChatAbort.ts
 * @stamp 2026-10-21
 * @architectural-role Orchestrator — the Stop button's server side: abort the turn running for one
 * chat, if there is one
 * @description
 * The work behind POST /v1/chat/abort. Split out of httpServer.ts the same way
 * handleUploadAttachment.ts's extraction is: this module never touches the raw ServerResponse and
 * never resolves an identity itself (authenticate() stays private to httpServer.ts), it takes the
 * already-authenticated caller, checks that the chat is really that caller's, and returns a plain
 * {status, body} pair for the route handler to send.
 *
 * Two separate questions, deliberately answered in this order:
 *   1. Does this chat exist *for this user*? Ownership is checked through the same
 *      ChatSessionStore.getChat() every other chat route uses, so it is the store's own
 *      row-level scoping deciding (principles.md §4), never a user id taken from the request.
 *      An unknown chat and someone else's chat are the same 404 — the caller learns nothing about
 *      rows that aren't theirs.
 *   2. Is a turn actually in flight for it? turnAbort.ts owns that map; abortTurn() atomically
 *      answers and aborts, so this module cannot race a turn finishing between "is it active" and
 *      "stop it". 404 is the honest answer when nothing was running — the client's Stop arrived
 *      after the turn had already closed (a very common, entirely benign race).
 *
 * This file does not clear the partial transcript, write an assistant row, or decide what the
 * aborted client should render: a stopped turn's user row was already persisted by
 * chatTurnPersistence.ts, and the HTTP response the aborted request itself is holding is what
 * tells that client the turn ended.
 *
 * @api-declaration
 * abortChatTurn({ chats }, userId, body) — validates { chat_id }, checks ownership, aborts any
 *   registered turn for that id. Returns:
 *     400 { error } when chat_id is missing/not a string
 *     404 { error: 'unknown chat' } when the chat is not the caller's
 *     404 { error: 'no turn in flight for this chat' } when nothing was running
 *     200 { aborted: true } when a turn was stopped
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads chat_sessions; mutates turnAbort.ts's controller map)
 *     state_ownership: []
 *     external_io:     [Postgres, through io/chatSessions.ts]
 */

import type { ChatSessionStore } from '../io/chatSessions.js';
import type { ChatTurnStore } from '../io/chatTurns.js';
import type { TurnCoordinator } from '../orchestrator/turnCoordinator.js';
import { abortTurn } from '../orchestrator/turnAbort.js';

export interface ChatAbortDeps {
  chats: ChatSessionStore;
  /** Durable turns, when this process has them. A durable turn's worker is not in turnAbort.ts's
   *  map under the chat id alone — the coordinator owns its controller — so Stop has to ask both. */
  chatTurns?: ChatTurnStore;
  turnCoordinator?: TurnCoordinator;
}

export async function abortChatTurn(
  deps: ChatAbortDeps,
  userId: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const chatId = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).chat_id : undefined;
  if (typeof chatId !== 'string' || chatId.length === 0) {
    return { status: 400, body: { error: 'expected { chat_id: string }' } };
  }

  // Thumbnails are irrelevant to stopping a turn — skip the extra query.
  const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
  if (!detail) {
    return { status: 404, body: { error: 'unknown chat' } };
  }

  // The durable lane first: its worker holds the runTurn controller, so aborting it is what
  // actually stops the provider call, and it settles the turn row as 'stopped' itself. The
  // synchronous lane's registry is asked second, because a turn can only be in one of them.
  let durableStopped = false;
  if (deps.chatTurns && deps.turnCoordinator) {
    const active = await deps.chatTurns.active(userId, chatId).catch(() => undefined);
    if (active) {
      await deps.turnCoordinator.stop(userId, chatId, active.turnId);
      durableStopped = true;
    }
  }

  if (durableStopped) return { status: 200, body: { aborted: true } };

  if (!abortTurn(chatId)) {
    return { status: 404, body: { error: 'no turn in flight for this chat' } };
  }

  return { status: 200, body: { aborted: true } };
}
