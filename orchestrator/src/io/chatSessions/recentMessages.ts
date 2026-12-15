/**
 * @file orchestrator/src/io/chatSessions/recentMessages.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — read the recent stored messages of one chat
 * @description
 * The one read path for "the current conversation" that both the `get_recent_messages` core tool
 * and a package tool use. Without it, a tool would either have to guess the newest chat for the
 * user or reach into `chat_messages` itself — the first is wrong, the second couples a package to
 * a core table.
 *
 * The caller's `DbSession` is already opened with `withUserScope`, so RLS decides whether the
 * chat is visible; a chat id belonging to another member returns no rows, not an error. The query
 * selects the newest `limit` rows and re-orders them oldest-first, so the shape handed to a model
 * reads like the conversation it is.
 *
 * The limit is clamped here as well as in the tool's schema: this is a public package export, and
 * a caller that skips the schema should still not be able to ask for the whole table.
 *
 * @api-declaration
 *   readRecentChatMessages(session, chatId, limit?) — oldest-first messages, at most 50
 *   clampRecentLimit(value) — the effective limit (default 12)
 *   RecentChatMessage — { messageId, role, content, createdAt }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres read via the supplied scoped session)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '../postgres.js';

export interface RecentChatMessage {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export const RECENT_MESSAGES_DEFAULT = 12;
export const RECENT_MESSAGES_MAX = 50;

export function clampRecentLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return RECENT_MESSAGES_DEFAULT;
  return Math.min(RECENT_MESSAGES_MAX, Math.max(1, Math.trunc(value)));
}

interface RecentMessageRow {
  message_id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

export async function readRecentChatMessages(
  session: DbSession,
  chatId: string,
  limit?: number,
): Promise<RecentChatMessage[]> {
  const capped = clampRecentLimit(limit);
  const rows = await session.query<RecentMessageRow>(
    `select message_id, role, content, created_at
       from (
         select message_id, role, content, created_at
           from chat_messages
          where chat_id = $1
          order by created_at desc, message_id desc
          limit $2
       ) recent
      order by created_at, message_id`,
    [chatId, capped],
  );
  return rows.map((row) => ({
    messageId: row.message_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
  }));
}
