/**
 * @file orchestrator/src/server/chatTurns/routes.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — the durable chat-turn HTTP surface
 * @description
 * Four routes that replace "hold the socket open for the whole turn":
 *
 *   POST /v1/chat/turns                 accept one turn, answer 202 with its id
 *   GET  /v1/chat/turns/active?chat_id= the unfinished turn for a chat, if any
 *   GET  /v1/chat/turns/:id             one turn's record, plus its live text so far
 *   GET  /v1/chat/turns/:id/events      SSE: replay from ?after=/Last-Event-ID, then follow
 *   POST /v1/chat/turns/:id/stop        stop the worker
 *
 * Authentication and body reading stay in httpServer.ts (its own convention), so every function
 * here takes an already-authenticated userId and an already-parsed body. Nothing here imports
 * `node:http` except for the response types, and the only response this file writes itself is the
 * SSE stream — the JSON routes return a { status, body } pair for the caller to render.
 *
 * Acceptance persists the user message *before* the worker starts, for the same reason the
 * synchronous path did: a failed or interrupted turn must leave a recoverable transcript, and a
 * resend of the same content is then recognised rather than duplicated. The turn row itself is
 * written first, so the ordering on disk is turn → user row → provider call.
 *
 * Idempotency is the request_id. A client that lost its 202 (a backgrounded mobile tab whose
 * socket died) retries the identical UUID and this route returns the same turn — including when
 * that turn has already completed, which is the only way such a client can learn the answer
 * instead of sending the message a second time.
 *
 * The SSE endpoint is an *observer*. Its close handler only removes the listener; it never
 * aborts the turn. Compare the synchronous route, whose close handler was the abort
 * (orchestrator/src/server/httpServer.ts's res.on('close')). That inversion is the whole feature.
 *
 * A turn whose live buffer has been evicted answers `found: false` on subscribe; the client falls
 * back to canonical state, which is correct because the worker persists before it settles.
 *
 * @api-declaration
 * acceptTurn(deps, userId, body) — { status, body } (202 accepted / 200 replay / 409 busy / 400)
 * readActiveTurn(deps, userId, chatId) — { status, body }
 * readTurn(deps, userId, chatId, turnId) — { status, body }; includes the live snapshot
 * streamTurnEvents(deps, userId, chatId, turnId, afterSeq, res) — writes SSE and returns
 * stopTurn(deps, userId, chatId, turnId) — { status, body }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the store, SSE writes, worker start)
 *     state_ownership: []
 *     external_io:     [Postgres, the response stream, the turn coordinator]
 */

import type { ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import type { ChatTurnRecord, ChatTurnIntent } from '../../io/chatTurns.js';
import { ChatTurnBusyError } from '../../io/chatTurns.js';
import type { TurnLiveFrame } from '../../orchestrator/turnLiveProjection.js';
import { persistUserMessageBeforeTurn } from '../chatTurnPersistence.js';
import { UUID, publicTurn, userContentOf } from './model.js';
import type { AcceptTurnBody, ChatTurnRouteDeps, TurnRouteResponse } from './types.js';

export async function acceptTurn(
  deps: ChatTurnRouteDeps,
  userId: string,
  body: AcceptTurnBody,
): Promise<TurnRouteResponse> {
  const chatId = body.chat_id;
  if (typeof chatId !== 'string' || chatId === '') {
    return { status: 400, body: { error: 'chat_id is required' } };
  }
  const requestId = body.request_id;
  if (typeof requestId !== 'string' || !UUID.test(requestId)) {
    return { status: 400, body: { error: 'request_id must be a UUID' } };
  }
  const content = userContentOf(body);
  if (content === undefined) {
    return { status: 400, body: { error: 'content (or a messages array ending in a user message) is required' } };
  }

  const intent: ChatTurnIntent = {
    content,
    ...(body.attachments?.length ? { attachments: body.attachments } : {}),
    ...(body.images?.length ? { images: body.images } : {}),
    ...(body.model !== undefined ? { model: body.model } : {}),
  };

  let accepted: { turn: ChatTurnRecord; created: boolean };
  try {
    accepted = await deps.chatTurns.accept(userId, chatId, requestId, intent);
  } catch (err) {
    // Structural, not instanceof: a store fake or a wrapped driver error must still be recognised
    // as the busy refusal it is, and the only thing that distinguishes it is its name.
    if (err instanceof ChatTurnBusyError || (err as { name?: unknown })?.name === 'ChatTurnBusyError') {
      const activeTurn = (err as ChatTurnBusyError).activeTurn;
      return {
        status: 409,
        body: {
          error: 'a turn is already running for this chat',
          code: 'CHAT_TURN_ACTIVE',
          ...(activeTurn ? { active: publicTurn(activeTurn) } : {}),
        },
      };
    }
    throw err;
  }

  // A replay of an already-accepted request: the user row is already on disk (or the turn already
  // settled), so nothing is written and no worker is started.
  if (!accepted.created) {
    return {
      status: 200,
      body: { turn: publicTurn(accepted.turn), live: deps.turnLive.snapshot(userId, chatId, accepted.turn.turnId) },
    };
  }

  const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
  if (!detail) {
    await deps.chatTurns.complete(userId, chatId, accepted.turn.turnId, {
      status: 'failed',
      error: 'unknown chat_id',
    });
    return { status: 404, body: { error: 'unknown chat_id' } };
  }

  // User row first, exactly as before the durable split: on disk before any provider call, so an
  // interrupted turn is still recoverable and a resend dedupes rather than duplicating.
  try {
    const thumbnails = (body.images ?? []).flatMap((image) =>
      image.thumbnail ? [{ mimeType: image.thumbnail.mimeType, bytes: Buffer.from(image.thumbnail.base64, 'base64') }] : [],
    );
    // Full-resolution originals too: written in the same transaction as the user row, so the next
    // turn can replay them (io/chatImages.ts) instead of the photo dying with this request.
    await persistUserMessageBeforeTurn(
      deps.chats,
      userId,
      chatId,
      detail.messages,
      { role: 'user', content },
      thumbnails,
      (body.images ?? []).map(({ mimeType, base64 }) => ({ mimeType, base64 })),
    );
  } catch (err) {
    log.error(`failed to persist the user message for chat ${chatId} — not starting the turn`, err);
    await deps.chatTurns.complete(userId, chatId, accepted.turn.turnId, {
      status: 'failed',
      error: 'failed to persist the user message',
    });
    return { status: 500, body: { error: 'failed to persist the user message' } };
  }

  deps.turnCoordinator.start(accepted.turn, userId);
  return {
    status: 202,
    body: { turn: publicTurn(accepted.turn), live: deps.turnLive.snapshot(userId, chatId, accepted.turn.turnId) },
  };
}

export async function readActiveTurn(
  deps: ChatTurnRouteDeps,
  userId: string,
  chatId: string,
): Promise<TurnRouteResponse> {
  const turn = await deps.chatTurns.active(userId, chatId);
  if (!turn) return { status: 200, body: { turn: null } };
  return {
    status: 200,
    body: { turn: publicTurn(turn), live: deps.turnLive.snapshot(userId, chatId, turn.turnId) },
  };
}

export async function readTurn(
  deps: ChatTurnRouteDeps,
  userId: string,
  chatId: string,
  turnId: string,
): Promise<TurnRouteResponse> {
  const turn = await deps.chatTurns.get(userId, chatId, turnId);
  if (!turn) return { status: 404, body: { error: 'turn not found' } };
  return {
    status: 200,
    body: { turn: publicTurn(turn), live: deps.turnLive.snapshot(userId, chatId, turn.turnId) },
  };
}

export async function stopTurn(
  deps: ChatTurnRouteDeps,
  userId: string,
  chatId: string,
  turnId: string,
): Promise<TurnRouteResponse> {
  const existing = await deps.chatTurns.get(userId, chatId, turnId);
  if (!existing) return { status: 404, body: { error: 'turn not found' } };
  const turn = await deps.turnCoordinator.stop(userId, chatId, turnId);
  return { status: 200, body: { turn: turn ? publicTurn(turn) : publicTurn(existing) } };
}

/** SSE observation. `afterSeq` is where the observer got to; a client that has never seen this
 *  turn passes undefined and receives a snapshot frame first. Returns once the connection closes
 *  or the turn settles — never aborts anything. */
export function streamTurnEvents(
  deps: ChatTurnRouteDeps,
  userId: string,
  chatId: string,
  turnId: string,
  afterSeq: number | undefined,
  res: ServerResponse,
): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    // Traefik/nginx buffer a proxied response by default, which would hold every delta until the
    // turn ended (chatCompletionStream.ts's own note on the same header).
    'x-accel-buffering': 'no',
  });

  const subscription = deps.turnLive.subscribe(userId, chatId, turnId, afterSeq, (frame: TurnLiveFrame) => {
    if (res.destroyed || res.writableEnded) return;
    res.write(`id: ${frame.seq}\nevent: turn\ndata: ${JSON.stringify(frame)}\n\n`);
    if (frame.type === 'settled' || frame.type === 'failed') res.end();
  });

  if (!subscription.found) {
    res.write(`event: unavailable\ndata: ${JSON.stringify({ message: 'live turn expired' })}\n\n`);
    res.end();
    return;
  }
  if (res.destroyed || res.writableEnded) {
    subscription.close();
    return;
  }

  // A silent turn (a long tool round before the first token) must not be reaped by a proxy idle
  // timeout. The synchronous path had exactly this gap; 15s is comfortably under any default.
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
  }, 15_000);

  res.on('close', () => {
    clearInterval(heartbeat);
    // Detaching an observer. Deliberately NOT aborting the turn — that inversion is the feature.
    subscription.close();
  });
}
