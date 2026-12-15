/**
 * @file orchestrator/src/server/chatTurns/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the chat-turn route vocabulary: dependency slice, response pair, accept body
 * @description
 * Type-only module: the contract between the durable chat-turn routes and their caller
 * (httpServer.ts). Holding these here lets routes.ts and model.ts depend on one description of the
 * dependencies instead of on each other, and keeps the HTTP entry point from importing the
 * backend stores directly.
 *
 * `ChatTurnRouteDeps` is deliberately a slice, not HttpServerDeps: HttpServerDeps satisfies it
 * structurally, so the caller passes itself and the routes stay testable with four fakes.
 *
 * @api-declaration
 * ChatTurnRouteDeps — chats, chatTurns, turnCoordinator, turnLive
 * TurnRouteResponse — { status, body } for the JSON routes to render
 * AcceptTurnBody — chat_id, request_id, and either `content` or a final user entry in `messages`,
 *   plus optional attachments/images/model
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatSessionStore } from '../../io/chatSessions.js';
import type { ChatTurnStore } from '../../io/chatTurns.js';
import type { TurnCoordinator } from '../../orchestrator/turnCoordinator.js';
import type { TurnLiveProjection } from '../../orchestrator/turnLiveProjection.js';
import type { IncomingAttachment, IncomingImage } from '../openai.js';

/** The slice of HttpServerDeps these routes need. HttpServerDeps satisfies it structurally. */
export interface ChatTurnRouteDeps {
  chats: ChatSessionStore;
  chatTurns: ChatTurnStore;
  turnCoordinator: TurnCoordinator;
  turnLive: TurnLiveProjection;
}

export interface TurnRouteResponse {
  status: number;
  body: unknown;
}

export interface AcceptTurnBody {
  chat_id?: string;
  request_id?: string;
  /** The new user message. A client that still sends a full `messages` array has its last user
   *  entry used instead — history is never trusted from the request (it is re-read server-side),
   *  so accepting both shapes costs nothing and keeps older clients working. */
  content?: string;
  messages?: { role: string; content: string }[];
  attachments?: IncomingAttachment[];
  images?: IncomingImage[];
  model?: string;
}
