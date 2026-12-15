/**
 * @file orchestrator/src/io/chatTurns/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the chat_turns row shape and its two derivations
 * @description
 * The mapping layer between a Postgres row and the record the server reasons about, plus the one
 * classification the store needs: does this error mean a unique index refused the write?
 *
 * `toRecord` is a straight column rename, deliberately total: there is no branch, so a new column
 * cannot be silently dropped from the API shape without failing to compile here.
 *
 * `isUniqueViolation` answers only "was this SQLSTATE 23505". Which index fired is the caller's
 * question, and `accept` answers it by reading the row back: either request_id raced another retry
 * (identical intent — answer with that row) or chat_turns_one_unfinished refused a second,
 * different turn (refuse, and name the active one). Guessing from the error text would couple this
 * to Postgres's message wording.
 *
 * `TURN_COLUMNS` lives here because it is the select list that defines the row shape `toRecord`
 * consumes; the store interpolates it into every query so the two cannot drift apart.
 *
 * @api-declaration
 * TURN_COLUMNS — the nine columns every turn read returns, in TurnRow order
 * TurnRow — one chat_turns row, snake_case
 * toRecord(row) -> ChatTurnRecord — column rename, nothing else
 * isUniqueViolation(err) -> boolean — true for SQLSTATE 23505 and nothing else
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatTurnRecord, ChatTurnStatus } from './types.js';

export const TURN_COLUMNS =
  'turn_id, chat_id, request_id, status, content, error, created_at, started_at, finished_at';

export interface TurnRow {
  turn_id: string;
  chat_id: string;
  request_id: string;
  status: ChatTurnStatus;
  content: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export function toRecord(row: TurnRow): ChatTurnRecord {
  return {
    turnId: row.turn_id,
    chatId: row.chat_id,
    requestId: row.request_id,
    status: row.status,
    content: row.content,
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

const UNIQUE_VIOLATION = '23505';

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === UNIQUE_VIOLATION;
}
