/**
 * @file orchestrator/src/io/chatTurns/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public shapes and terminal-status set of a chat turn
 * @description
 * The vocabulary of the durable chat turn: its status set, the row the store hands back, the intent
 * a client sent, the outcome a worker settled it with, and the store interface itself. Moved
 * verbatim out of io/chatTurns.ts so the store module below can be about SQL and nothing else.
 *
 * `TERMINAL_TURN_STATUSES` is the one-way edge of the state machine: nothing transitions out of
 * those four. Terminal transitions are idempotent, so a worker whose response died mid-write can
 * call `complete` again and get the settled row back unchanged.
 *
 * `ChatTurnBusyError` is data, not behaviour: it carries the turn that holds the chat's unfinished
 * slot so the route can answer 409 with that turn instead of making the client guess. Its
 * `instanceof` check survives even across the two module copies the runtime can end up with,
 * because handleChatTurns.ts also matches on `name`.
 *
 * @api-declaration
 * ChatTurnStatus — 'accepted' | 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted'
 * TERMINAL_TURN_STATUSES — completed/failed/stopped/interrupted; no transition leaves them
 * ChatTurnRecord — one chat_turns row as the rest of the server sees it
 * ChatTurnIntent — content plus the optional attachments/images/model a retry needs
 * ChatTurnBusyError — a different turn already holds this chat's unfinished slot
 * ChatTurnOutcome — the terminal status plus an optional error string
 * ChatTurnStore — accept/claim/loadIntent/complete/get/active/interruptUnfinished
 *
 * @contract
 *   assertions:
 *     purity:          pure (declarations, one frozen-in-practice constant, one error class)
 *     state_ownership: []
 *     external_io:     []
 */

export type ChatTurnStatus =
  | 'accepted'
  | 'running'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted';

/** Terminal statuses: nothing transitions out of these. */
export const TERMINAL_TURN_STATUSES = ['completed', 'failed', 'stopped', 'interrupted'] as const;

export interface ChatTurnRecord {
  turnId: string;
  chatId: string;
  requestId: string;
  status: ChatTurnStatus;
  /** The new user message this turn runs. Null once the turn has settled. */
  content: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** Everything a turn needs to reproduce itself after a lost acknowledgement. The client never
 *  supplies history: it is re-read from chat_messages so a stale browser cannot replay a
 *  transcript the server has moved past. */
export interface ChatTurnIntent {
  content: string;
  attachments?: unknown;
  images?: unknown;
  model?: string;
}

/** A different turn already holds this chat's unfinished slot. The route turns this into a 409
 *  carrying the active turn, so the client can reattach to it instead of guessing. */
export class ChatTurnBusyError extends Error {
  constructor(public readonly activeTurn: ChatTurnRecord | undefined) {
    super('a turn is already running for this chat');
    this.name = 'ChatTurnBusyError';
  }
}

export interface ChatTurnOutcome {
  status: Extract<ChatTurnStatus, 'completed' | 'failed' | 'stopped' | 'interrupted'>;
  error?: string;
}

export interface ChatTurnStore {
  accept(
    userId: string,
    chatId: string,
    requestId: string,
    intent: ChatTurnIntent,
  ): Promise<{ turn: ChatTurnRecord; created: boolean }>;
  claim(userId: string, chatId: string, turnId: string): Promise<ChatTurnRecord | undefined>;
  /** The payload accepted for this turn, for the worker that runs it. Only meaningful before the
   *  turn settles — the columns are cleared then, because chat_messages is the record afterwards. */
  loadIntent(userId: string, chatId: string, turnId: string): Promise<ChatTurnIntent | undefined>;
  complete(
    userId: string,
    chatId: string,
    turnId: string,
    outcome: ChatTurnOutcome,
  ): Promise<ChatTurnRecord | undefined>;
  get(userId: string, chatId: string, turnId: string): Promise<ChatTurnRecord | undefined>;
  active(userId: string, chatId: string): Promise<ChatTurnRecord | undefined>;
  interruptUnfinished(): Promise<number>;
}
