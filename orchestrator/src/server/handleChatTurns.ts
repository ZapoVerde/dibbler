/**
 * @file orchestrator/src/server/handleChatTurns.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the chat turn routes
 * @description
 * The split moved the durable chat-turn surface into ./chatTurns/{types,model,routes}.ts along its
 * role fault line: the route vocabulary, the pure projections (publicTurn / userContentOf), and
 * the handlers that sequence the store, the persistence step, the coordinator and the SSE stream.
 * This file only composes them back into the surface httpServer.ts and the turn-control routes
 * already import, so no caller had to change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the split
 * separated; put new behaviour in the module that owns it and re-export the name.
 *
 * @api-declaration
 * Same names as before the split: ChatTurnRouteDeps / TurnRouteResponse / AcceptTurnBody, the five
 * handlers acceptTurn / readActiveTurn / readTurn / stopTurn / streamTurnEvents, and the
 * isFirstAssistantReply re-export from chatTurnPersistence
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { AcceptTurnBody, ChatTurnRouteDeps, TurnRouteResponse } from './chatTurns/types.js';
export {
  acceptTurn,
  readActiveTurn,
  readTurn,
  stopTurn,
  streamTurnEvents,
} from './chatTurns/routes.js';
/** Re-exported so a caller that only has the route module does not also need chatTurnPersistence. */
export { isFirstAssistantReply } from './chatTurnPersistence.js';
