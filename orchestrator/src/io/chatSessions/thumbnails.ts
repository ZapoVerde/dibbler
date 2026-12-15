/**
 * @file orchestrator/src/io/chatSessions/thumbnails.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat message thumbnails: read for history, sweep for retention
 * @description
 * The two Postgres seams for chat_message_thumbnails (db/migrations/0046_chat_message_thumbnails.sql),
 * split out of io/chatSessions.ts. loadChatThumbnails is the read shapeMessages uses to attach a
 * message's previews; pruneExpiredThumbnails is the retention sweep driven by
 * orchestrator/chatThumbnailRetention.ts. Everything else about a thumbnail is cascade-deleted
 * with its message/chat, so edit/truncate/delete need no thumbnail-specific cleanup here.
 *
 * Filtering on expires_at in the read (not just relying on the periodic sweep) means a thumbnail
 * stops being visible the moment its 30-day window closes, even if the sweep hasn't run yet.
 *
 * pruneExpiredThumbnails cannot run under withSystemScope alone: the table is FORCE-RLS and its
 * policy reads app_current_user_id(), which is null outside withUserScope — a system-scoped delete
 * would match nothing. It therefore enumerates users system-scoped (users is the one table with
 * no RLS of its own) and deletes each user's expired rows inside that user's own scope, the same
 * shape chatMemorySync.ts's tick already uses to walk every user.
 *
 * @api-declaration
 * createThumbnailSlice(db) -> { pruneExpiredThumbnails } — the ChatSessionStore slice.
 * loadChatThumbnails(session, chatId) — message_id -> visible thumbnails, in ordinal order.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from '../postgres.js';
import type { ChatSessionStore, ChatThumbnail } from './types.js';

/** Every thumbnail visible for a chat, grouped by message. Filtering on expires_at here (not just
 *  relying on the periodic sweep) means a thumbnail stops being visible the moment its window
 *  closes, even if the sweep hasn't run yet. */
export async function loadChatThumbnails(session: DbSession, chatId: string): Promise<Map<string, ChatThumbnail[]>> {
  const rows = await session.query<{ message_id: string; mime_type: string; bytes: Buffer }>(
    `select message_id, mime_type, bytes from chat_message_thumbnails
     where chat_id = $1 and expires_at > now() order by message_id, ordinal`,
    [chatId],
  );
  const byMessage = new Map<string, ChatThumbnail[]>();
  for (const row of rows) {
    const list = byMessage.get(row.message_id) ?? [];
    list.push({ mimeType: row.mime_type, base64: row.bytes.toString('base64') });
    byMessage.set(row.message_id, list);
  }
  return byMessage;
}

export function createThumbnailSlice(db: PostgresClient): Pick<ChatSessionStore, 'pruneExpiredThumbnails'> {
  return {
    async pruneExpiredThumbnails() {
      // withSystemScope alone can't do this: chat_message_thumbnails is FORCE-RLS and the policy
      // reads app_current_user_id(), which is null outside withUserScope — so a system-scoped
      // delete would match nothing. Enumerate users system-scoped (users is the one table with no
      // RLS of its own) and delete each user's expired rows inside that user's scope, the same
      // shape chatMemorySync.ts's tick already uses to walk every user.
      const users = await db.withSystemScope((session) =>
        session.query<{ user_id: string }>('select user_id from users'),
      );
      let removed = 0;
      for (const { user_id: userId } of users) {
        removed += await db.withUserScope(userId, async (session) => {
          const rows = await session.query<{ thumbnail_id: string }>(
            'delete from chat_message_thumbnails where expires_at <= now() returning thumbnail_id',
          );
          return rows.length;
        });
      }
      return removed;
    },
  };
}
