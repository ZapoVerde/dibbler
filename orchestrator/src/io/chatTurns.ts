/**
 * @file orchestrator/src/io/chatTurns.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the chat turn store modules
 * @description
 * The public import boundary for the durable record of a chat turn. The turn worker, the turn
 * control routes and the boot wiring import these names from this path, so it stays a façade
 * rather than forcing them to care where the implementation moved. This file contains no
 * implementation and must not accumulate any again.
 *
 * The module was one 310-line file, past the §10 budget. It is now split along the seams its own
 * preamble already implied, one role per module under chatTurns/:
 *
 *   types.ts  Pure Function — ChatTurnStatus, TERMINAL_TURN_STATUSES, ChatTurnRecord,
 *             ChatTurnIntent, ChatTurnBusyError, ChatTurnOutcome, ChatTurnStore
 *   model.ts  Pure Function — TURN_COLUMNS, TurnRow, toRecord, isUniqueViolation
 *   store.ts  Stateful Owner — createChatTurnStore, the sole writer of a chat_turns row
 *
 * Behaviour and transaction boundaries are unchanged: accept still dedupes before inserting and
 * still reads the row back after a 23505, terminal transitions still clear the request payload,
 * the terminal set is still the same four statuses, and every method still opens its own
 * db.withUserScope in the pre-split order. The design notes that used to live here moved with the
 * code they describe.
 *
 * @api-declaration
 * ChatTurnStatus, TERMINAL_TURN_STATUSES, ChatTurnRecord, ChatTurnIntent, ChatTurnBusyError,
 * ChatTurnOutcome, ChatTurnStore — the shapes io/chatTurns/store.ts implements
 * createChatTurnStore(db) — ChatTurnStore over one PostgresClient
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export type {
  ChatTurnIntent,
  ChatTurnOutcome,
  ChatTurnRecord,
  ChatTurnStatus,
  ChatTurnStore,
} from './chatTurns/types.js';
export { ChatTurnBusyError, TERMINAL_TURN_STATUSES } from './chatTurns/types.js';
export { createChatTurnStore } from './chatTurns/store.js';
