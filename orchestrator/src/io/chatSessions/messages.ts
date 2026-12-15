/**
 * @file orchestrator/src/io/chatSessions/messages.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — chat message append/delete/truncate and the shared read shape
 * @description
 * The message half of the chat-session store, split out of io/chatSessions.ts. appendMessages
 * writes a turn's user/assistant rows (plus thumbnails and full-resolution images) in one
 * transaction and bumps the session's updated_at; deleteMessage and truncateMessagesFrom remove
 * rows using the same (created_at, message_id) ordering getChat displays.
 *
 * Every write that changes which text a chat contains must invalidate the derived memory covering
 * that text, not just the in-place edits in io/chatMessageVariants.ts. deleteMessage and
 * truncateMessagesFrom therefore call invalidateDerivedMemoryFrom in the same transaction, and
 * strictly *before* deleting: the invalidation finds the target's (created_at, message_id) by
 * selecting the message row itself, so after the delete it would silently match nothing and leave
 * a summary describing text that no longer exists.
 *
 * shapeMessages is the one place a message row becomes the shape a client sees — getChat and the
 * edit/swipe responses must not drift (a variant's metadata missing from one of them is exactly the
 * bug that would make a swipe look like it didn't happen).
 *
 * appendMessages uses clock_timestamp(), not the column's `default now()`: now() is frozen for the
 * whole transaction, so a multi-message insert (one user + one assistant turn) would give every row
 * the identical created_at and leave ordering to an arbitrary UUID tiebreak. clock_timestamp()
 * actually advances between statements, keeping messages in order.
 *
 * `store` is where a message's full-resolution attachments are written (io/chatImages.ts). It is
 * optional only so the verification scripts that construct a store against a fake pool need not
 * own a filesystem; a real deployment always supplies one, and appendMessages refuses to accept
 * images without it rather than silently dropping them.
 *
 * @api-declaration
 * createMessageSlice(db, store?) -> { appendMessages, deleteMessage, truncateMessagesFrom } — the
 *   ChatSessionStore slice.
 * shapeMessages(session, chatId, rows, includeThumbnails) — rows to StoredChatMessage[], with
 *   visible thumbnails and swipe metadata.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres, ImageStore]
 */

import type { PostgresClient, DbSession } from '../postgres.js';
import { invalidateDerivedMemoryFrom, loadSwipeMeta, type MessageRow } from '../chatMessageVariants.js';
import { log } from '../logger.js';
import {
  insertMessageImages,
} from '../chatImages.js';
import type { ImageStore } from '../vision/imageStore.js';
import { loadChatThumbnails } from './thumbnails.js';
import type { ChatSessionStore, ChatThumbnail, StoredChatMessage } from './types.js';

/** The one place a message row becomes the shape a client sees — getChat and the edit/swipe
 *  responses must not drift (a variant's metadata missing from one of them is exactly the bug
 *  that would make a swipe look like it didn't happen). */
export async function shapeMessages(
  session: DbSession,
  chatId: string,
  rows: readonly MessageRow[],
  includeThumbnails: boolean,
): Promise<StoredChatMessage[]> {
  const thumbnails = includeThumbnails ? await loadChatThumbnails(session, chatId) : new Map<string, ChatThumbnail[]>();
  const swipeMeta = await loadSwipeMeta(session, rows);
  return rows.map((row) => {
    const meta = swipeMeta.get(row.message_id);
    return {
      messageId: row.message_id,
      role: row.role,
      content: row.content,
      reasoning: row.reasoning ?? undefined,
      ...(row.role === 'assistant' && row.used_tools ? { usedTools: true } : {}),
      thumbnails: thumbnails.get(row.message_id) ?? [],
      ...(meta ? { swipes: meta } : {}),
      ...(row.active_swipe_id ? { activeSwipeId: row.active_swipe_id } : {}),
      createdAt: row.created_at,
    };
  });
}

export function createMessageSlice(
  db: PostgresClient,
  store?: ImageStore,
): Pick<ChatSessionStore, 'appendMessages' | 'deleteMessage' | 'truncateMessagesFrom'> {
  return {
    async appendMessages(userId, chatId, messages) {
      if (messages.length === 0) return;
      await db.withUserScope(userId, async (session) => {
        for (const message of messages) {
          // clock_timestamp(), not the column's `default now()` — now() is frozen for the whole
          // transaction, so a multi-message insert (one user + one assistant turn) would give
          // every row the identical created_at and leave ordering to an arbitrary UUID tiebreak.
          // clock_timestamp() actually advances between statements, keeping messages in order.
          const [inserted] = await session.query<{ message_id: string }>(
            `insert into chat_messages (chat_id, user_id, role, content, reasoning, used_tools, created_at)
             values ($1, $2, $3, $4, $5, $6, clock_timestamp()) returning message_id`,
            [chatId, userId, message.role, message.content, message.reasoning ?? null, message.usedTools === true],
          );
          // expires_at is left to the column's own `now() + interval '30 days'` default — the TTL
          // lives in one place (the migration), not duplicated here.
          for (const [ordinal, thumbnail] of (message.thumbnails ?? []).entries()) {
            await session.query(
              `insert into chat_message_thumbnails (message_id, chat_id, user_id, ordinal, mime_type, bytes)
               values ($1, $2, $3, $4, $5, $6)`,
              [inserted!.message_id, chatId, userId, ordinal, thumbnail.mimeType, thumbnail.bytes],
            );
          }
          // Full-resolution originals, in the same transaction as the message: a failure here must
          // roll the message back too, or the turn would claim an image the transcript cannot show.
          if (message.images?.length) {
            if (!store) throw new Error('chat image storage is not configured — refusing to drop an attached image');
            await insertMessageImages(
              session,
              store,
              { messageId: inserted!.message_id, chatId, userId },
              message.images,
            );
          }
        }
        await session.query('update chat_sessions set updated_at = now() where chat_id = $1', [chatId]);
      });
    },

    async deleteMessage(userId, chatId, messageId) {
      return db.withUserScope(userId, async (session) => {
        // Invalidate first, delete second. invalidateDerivedMemoryFrom locates the target's
        // (created_at, message_id) by selecting the message row, so running it after the delete
        // would match nothing and leave derived summaries describing text that is gone.
        const invalidated = await invalidateDerivedMemoryFrom(session, chatId, messageId);
        if (invalidated > 0) {
          log.info('invalidated derived chat memory after a message delete', { chatId, messageId, invalidated });
        }
        const rows = await session.query<{ message_id: string }>(
          'delete from chat_messages where message_id = $1 and chat_id = $2 returning message_id',
          [messageId, chatId],
        );
        if (rows.length === 0) return false;
        await session.query('update chat_sessions set updated_at = now() where chat_id = $1', [chatId]);
        return true;
      });
    },

    async truncateMessagesFrom(userId, chatId, messageId) {
      return db.withUserScope(userId, async (session) => {
        // Same ordering trap as deleteMessage: invalidate against the target row while it still
        // exists, then remove it and everything chronologically after it.
        const invalidated = await invalidateDerivedMemoryFrom(session, chatId, messageId);
        if (invalidated > 0) {
          log.info('invalidated derived chat memory after a message truncate', { chatId, messageId, invalidated });
        }
        // Row-value comparison against the target's own (created_at, message_id) — the exact same
        // tiebreak getChat's `order by created_at, message_id` uses, so "everything from here on"
        // means precisely what the UI displayed as "from here on".
        const rows = await session.query<{ message_id: string }>(
          `delete from chat_messages where chat_id = $1 and (created_at, message_id) >= (
             select created_at, message_id from chat_messages where message_id = $2 and chat_id = $1
           ) returning message_id`,
          [chatId, messageId],
        );
        if (rows.length === 0) return false;
        await session.query('update chat_sessions set updated_at = now() where chat_id = $1', [chatId]);
        return true;
      });
    },
  };
}
