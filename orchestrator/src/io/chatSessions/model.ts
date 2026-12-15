/**
 * @file orchestrator/src/io/chatSessions/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — chat_sessions row to public ChatSessionRow mapping
 * @description
 * Owns the SELECT column list every session read shares and the one translation from a snake_case
 * database row to the camelCase shape a client sees. Split out of io/chatSessions.ts so the slice
 * modules that read chat_sessions (list/create/get/update/archive/fork) can share it without
 * importing each other, and so the column list has a single owner rather than being copied.
 *
 * params defaults to {} rather than null: a chat created before params existed still has to hand
 * the turn path a usable object, and every reader treats "no params" and "empty params"
 * identically.
 *
 * @api-declaration
 * SESSION_COLUMNS — the column list createChat/updateChat/archiveChat/forkChat's RETURNING shares
 *   with the getChat/forkChat reads, so the shapes can't drift.
 * toSessionRow(row) — snake_case chat_sessions row to ChatSessionRow.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatParams, ChatSessionRow } from './types.js';

export interface SessionDbRow {
  chat_id: string;
  title: string;
  folder_id: string | null;
  params: ChatParams;
  tool_names: string[] | null;
  prompt_stack_id: string | null;
  canvas_note_id: string | null;
  parent_chat_id: string | null;
  fork_message_id: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export function toSessionRow(row: SessionDbRow): ChatSessionRow {
  return {
    chatId: row.chat_id,
    title: row.title,
    folderId: row.folder_id,
    params: row.params ?? {},
    toolNames: row.tool_names,
    promptStackId: row.prompt_stack_id,
    canvasNoteId: row.canvas_note_id,
    parentChatId: row.parent_chat_id,
    forkMessageId: row.fork_message_id,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const SESSION_COLUMNS =
  'chat_id, title, folder_id, params, tool_names, prompt_stack_id, canvas_note_id, parent_chat_id, fork_message_id, archived_at, created_at, updated_at';
