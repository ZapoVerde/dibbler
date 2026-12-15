/**
 * @file orchestrator/src/server/turnControlRoutes.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — turn status, the Stop button, and the durable turn surface
 * @description
 * Three routes that all answer "what is this chat's turn doing":
 *
 *   * GET /v1/chat/status — the polling side channel the frontend uses while waiting. It reports
 *     both the tool currently running (orchestrator/turnStatus.ts) and whether the turn is still
 *     in flight at all, reading the in-memory abort map *and* the durable turn store. Both are
 *     needed: a turn accepted through /v1/chat/turns is not in the abort map until its worker
 *     calls runTurn, which is exactly the moment a client is most likely to ask.
 *   * POST /v1/chat/abort — the Stop button, delegating ownership and the abort to
 *     handleChatAbort.ts. Authentication and body reading stay here because they are private to
 *     the HTTP layer.
 *   * /v1/chat/turns — the durable lane (server/handleChatTurns.ts owns the semantics). Acceptance
 *     is a 202 and a worker owns the turn; closing the connection only detaches an observer, which
 *     is the opposite of the synchronous completions route's behaviour and the whole point of the
 *     lane.
 *
 * A process with no durable store answers 503 rather than throwing: the many verification
 * fixtures never wire one, and "this deployment has no durable lane" is a true statement about it.
 *
 * The accept body is checked before it reaches acceptTurn (chatTurns/model.ts's
 * parseAcceptTurnBody): the OpenAI-shaped lane already refused a junk attachments/images value, and
 * this lane used to cast instead, storing it at face value for the worker to fail on later.
 *
 * @api-declaration
 * handleChatTurnStatus(req, res, deps) — GET /v1/chat/status?chat_id=
 * handleChatAbortRequest(req, res, deps) — POST /v1/chat/abort
 * handleChatTurnRoutes(req, res, deps) — the /v1/chat/turns family
 *
 * @contract
 *   assertions:
 *     purity:          impure (turn registries, durable turn store, SSE response)
 *     state_ownership: []
 *     external_io:     [Postgres (via deps.chatTurns), inbound HTTP]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { ChatSessionStore } from '../io/chatSessions.js';
import type { ChatTurnStore } from '../io/chatTurns.js';
import { isTurnActive } from '../orchestrator/turnAbort.js';
import type { TurnCoordinator } from '../orchestrator/turnCoordinator.js';
import type { TurnLiveProjection } from '../orchestrator/turnLiveProjection.js';
import { getTurnDownloads, getTurnStatus } from '../orchestrator/turnStatus.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { abortChatTurn } from './handleChatAbort.js';
import {
  acceptTurn,
  readActiveTurn,
  readTurn,
  stopTurn,
  streamTurnEvents,
  type ChatTurnRouteDeps,
} from './handleChatTurns.js';
import { parseAcceptTurnBody } from './chatTurns/model.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';

export interface TurnControlRouteDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  chats: ChatSessionStore;
  /** The accepted-turn store. Optional so a fixture without the durable lane can omit it. */
  chatTurns?: ChatTurnStore;
  turnCoordinator?: TurnCoordinator;
  turnLive?: TurnLiveProjection;
}

// A lightweight side channel for a chat still mid-flight — the frontend polls this while waiting,
// to show which tool loop.ts's runTurn is currently running (orchestrator/turnStatus.ts) and, from
// this block on, whether the turn is still in flight at all (`active`, orchestrator/turnAbort.ts's
// controller registry). That second flag is what lets a Stop button appear only when there is
// something to stop, and lets a client that sent a Stop wait for the turn to actually finish
// unwinding instead of guessing. taskId for a persisted-session turn is always its chat_id
// (httpServer.ts's own handleChatCompletions), so that's what this keys on; no status ever
// existing (not yet started, already finished, or a stateless Open WebUI turn with no chat_id) is
// a normal, empty response, not an error. `status` keeps its old meaning exactly: the current
// tool description, or null.
export async function handleChatTurnStatus(req: IncomingMessage, res: ServerResponse, deps: TurnControlRouteDeps): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  const chatId = new URL(req.url ?? '', 'http://placeholder').searchParams.get('chat_id');
  // `active` reads two registries: the in-memory abort map that the synchronous path (and the
  // Stop button) still uses, and the durable turn store, which is the one that survives a restart.
  // A turn accepted through /v1/chat/turns is not in the abort map at all until its worker calls
  // runTurn, so checking only the map would answer "not active" for the first moments of a durable
  // turn — exactly when a client is most likely to be asking.
  let durableActive = false;
  if (chatId && deps.chatTurns) {
    durableActive = (await deps.chatTurns.active(userId, chatId).catch(() => undefined)) !== undefined;
  }
  sendJson(res, 200, {
    status: chatId ? (getTurnStatus(chatId) ?? null) : null,
    active: chatId ? isTurnActive(chatId) || durableActive : false,
    // Files this turn's tools produced, so an open chat can save them without the tool result ever
    // reaching the browser. Kept after the label is cleared, so the last poll still sees them.
    downloads: chatId ? getTurnDownloads(chatId) : [],
  });
}

// POST /v1/chat/abort — the Stop button. Authentication and body reading stay here (both are
// private to this file, per its own convention); ownership + the actual abort are handleChatAbort.ts's.
export async function handleChatAbortRequest(req: IncomingMessage, res: ServerResponse, deps: TurnControlRouteDeps): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const { status, body: responseBody } = await abortChatTurn(
    {
      chats: deps.chats,
      ...(deps.chatTurns ? { chatTurns: deps.chatTurns } : {}),
      ...(deps.turnCoordinator ? { turnCoordinator: deps.turnCoordinator } : {}),
    },
    userId,
    body,
  );
  sendJson(res, status, responseBody);
}

// The durable chat-turn surface (server/handleChatTurns.ts owns the semantics). Authentication and
// body reading stay here — both are private to this file, per its own convention — and the route
// module returns a { status, body } pair except for the SSE observer, which writes its own stream.
//
// Shape:
//   POST /v1/chat/turns                 { chat_id, request_id, content | messages, ... }
//   GET  /v1/chat/turns/active?chat_id=
//   GET  /v1/chat/turns/:id
//   GET  /v1/chat/turns/:id/events?after=N   (also honours Last-Event-ID)
//   POST /v1/chat/turns/:id/stop
export async function handleChatTurnRoutes(req: IncomingMessage, res: ServerResponse, deps: TurnControlRouteDeps): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  // Optional deps: a deployment (or a verify fixture) without the durable store simply has no
  // durable lane. Failing loudly here beats every route throwing a TypeError.
  if (!deps.chatTurns || !deps.turnCoordinator || !deps.turnLive) {
    sendJson(res, 503, { error: 'durable chat turns are unavailable in this process' });
    return;
  }
  const routeDeps: ChatTurnRouteDeps = {
    chats: deps.chats,
    chatTurns: deps.chatTurns,
    turnCoordinator: deps.turnCoordinator,
    turnLive: deps.turnLive,
  };

  const url = new URL(req.url ?? '/v1/chat/turns', 'http://placeholder');
  const segments = url.pathname.split('/').filter(Boolean); // ['v1','chat','turns', ...]

  if (req.method === 'POST' && segments.length === 3) {
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendBodyReadError(res, err);
      return;
    }
    const parsed = parseAcceptTurnBody(body);
    if ('error' in parsed) {
      sendJson(res, 400, { error: parsed.error });
      return;
    }
    const result = await acceptTurn(routeDeps, userId, parsed.body);
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === 'GET' && segments.length === 4 && segments[3] === 'active') {
    const chatId = url.searchParams.get('chat_id');
    if (!chatId) {
      sendJson(res, 400, { error: 'chat_id is required' });
      return;
    }
    const result = await readActiveTurn(routeDeps, userId, chatId);
    sendJson(res, result.status, result.body);
    return;
  }

  const chatId = url.searchParams.get('chat_id');
  const turnId = segments[3];
  if (!turnId) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  // Every :id route needs the chat it belongs to — turns are chat-scoped in the store, and taking
  // it from a query parameter (rather than trusting a body) keeps the RLS scope and the lookup in
  // agreement. A missing chat_id is a malformed call, not a "not found".
  if (!chatId) {
    sendJson(res, 400, { error: 'chat_id is required' });
    return;
  }

  if (req.method === 'GET' && segments.length === 5 && segments[4] === 'events') {
    const rawAfter = url.searchParams.get('after') ?? req.headers['last-event-id'];
    const afterSeq = typeof rawAfter === 'string' && /^\d+$/.test(rawAfter) ? Number(rawAfter) : undefined;
    const existing = await deps.chatTurns.get(userId, chatId, turnId);
    if (!existing) {
      sendJson(res, 404, { error: 'turn not found' });
      return;
    }
    streamTurnEvents(routeDeps, userId, chatId, turnId, afterSeq, res);
    return;
  }

  if (req.method === 'POST' && segments.length === 5 && segments[4] === 'stop') {
    const result = await stopTurn(routeDeps, userId, chatId, turnId);
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === 'GET' && segments.length === 4) {
    const result = await readTurn(routeDeps, userId, chatId, turnId);
    sendJson(res, result.status, result.body);
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}
