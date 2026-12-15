/**
 * @file orchestrator/src/io/chatSessions/forks.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat branching (fork) and archival
 * @description
 * forkChat/archiveChat (db/migrations/0040_chat_branching.sql, docs/chat-memory.md), split out of
 * io/chatSessions.ts. A fork is a new chat_sessions row, constructed correct from birth rather
 * than detected-and-healed — messages up to and including forkFromMessageId are copied under fresh
 * message_ids (message_id is a global PK, so the parent's own rows can't be reused), and only the
 * chat_sync_points/chat_chunks/chat_memory_entries rows whose sync point falls at-or-before the
 * fork point come along too, so the new branch never inherits a "key idea" digest describing
 * something that happened after the point it branched from. (One known imprecision, accepted for
 * simplicity, same spirit as Canonize's own wholesale-snapshot-restore: chat_memory_entries stores
 * current content per topic_key, not a full version history, so an entry last touched by a
 * post-fork-point sync is skipped entirely rather than copied in its pre-fork-point form.)
 *
 * Only the active variant's content/reasoning travels: swipe history is not copied and
 * active_swipe_id is left at its null default, so a fork starts with canonical messages. Thumbnails
 * and full-resolution images travel with their original created_at/expires_at rather than
 * restarting their 30-day clock — forking is a view of history, not a reason to keep an attachment
 * longer. The image file itself is content-addressed and shared, so this copies rows, not bytes.
 *
 * archiveChat only stamps archived_at — orchestrator/src/orchestrator/chatMemorySync.ts's
 * archiveChatMemory (triggered by server/httpServer.ts right after) is what actually runs the
 * end-of-chat long-term-memory extraction; this store has no LLM/embeddings access to do that
 * itself.
 *
 * @api-declaration
 * createForkSlice(db) -> { forkChat, archiveChat } — the ChatSessionStore slice.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import { MESSAGE_COLUMNS, type MessageRow } from '../chatMessageVariants.js';
import { SESSION_COLUMNS, toSessionRow, type SessionDbRow } from './model.js';
import type { ChatSessionStore } from './types.js';

export function createForkSlice(db: PostgresClient): Pick<ChatSessionStore, 'forkChat' | 'archiveChat'> {
  return {
    async forkChat(userId, chatId, forkFromMessageId, title) {
      return db.withUserScope(userId, async (session) => {
        const parentRows = await session.query<SessionDbRow>(
          `select ${SESSION_COLUMNS} from chat_sessions where chat_id = $1`,
          [chatId],
        );
        if (!parentRows[0]) return undefined;
        const parent = toSessionRow(parentRows[0]);

        const messages = await session.query<MessageRow>(
          `select ${MESSAGE_COLUMNS} from chat_messages where chat_id = $1 order by created_at, message_id`,
          [chatId],
        );
        const forkIdx = messages.findIndex((m) => m.message_id === forkFromMessageId);
        if (forkIdx === -1) return undefined;
        const toCopy = messages.slice(0, forkIdx + 1);

        const newRows = await session.query<SessionDbRow>(
          `insert into chat_sessions (user_id, title, params, tool_names, prompt_stack_id, parent_chat_id, fork_message_id)
           values ($1, $2, $3, $4, $5, $6, $7)
           returning ${SESSION_COLUMNS}`,
          [
            userId,
            title ?? `Fork of ${parent.title}`,
            JSON.stringify(parent.params),
            parent.toolNames,
            parent.promptStackId,
            chatId,
            forkFromMessageId,
          ],
        );
        const newChatId = newRows[0]!.chat_id;

        // Fresh message_ids under the new chat_id (message_id is a global PK — the parent's own
        // rows can't be reused) — original created_at is preserved for provenance/ordering, and
        // reasoning comes along because it is part of what the assistant row said it thought.
        // Only the active variant's content/reasoning travels: swipe history is not copied, and
        // active_swipe_id is left at its null default, so a fork starts with canonical messages.
        const idMap = new Map<string, string>();
        for (const m of toCopy) {
          const [inserted] = await session.query<{ message_id: string }>(
            `insert into chat_messages (chat_id, user_id, role, content, reasoning, used_tools, created_at)
             values ($1, $2, $3, $4, $5, $6, $7)
             returning message_id`,
            [newChatId, userId, m.role, m.content, m.reasoning, m.used_tools, m.created_at],
          );
          idMap.set(m.message_id, inserted!.message_id);
        }

        // Thumbnails for the copied messages, re-keyed to their new message_ids. created_at and
        // expires_at are preserved rather than restarted: forking a chat is a view of history, not
        // a reason to keep the photo it branched from for another 30 days from now.
        const copiedThumbnails = await session.query<{
          message_id: string;
          ordinal: number;
          mime_type: string;
          bytes: Buffer;
          created_at: string;
          expires_at: string;
        }>(
          `select message_id, ordinal, mime_type, bytes, created_at, expires_at
           from chat_message_thumbnails where chat_id = $1 and message_id = any($2)`,
          [chatId, toCopy.map((m) => m.message_id)],
        );
        for (const t of copiedThumbnails) {
          await session.query(
            `insert into chat_message_thumbnails
               (message_id, chat_id, user_id, ordinal, mime_type, bytes, created_at, expires_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [idMap.get(t.message_id), newChatId, userId, t.ordinal, t.mime_type, t.bytes, t.created_at, t.expires_at],
          );
        }

        // Full-resolution attachments for the copied messages, re-keyed the same way and under the
        // same rule: the original expires_at travels rather than restarting, so branching a chat
        // never extends how long the photo it branched from is kept. The file itself is
        // content-addressed and shared, so this copies a row, not bytes.
        const copiedImages = await session.query<{
          message_id: string;
          ordinal: number;
          mime_type: string;
          sha256: string;
          file_path: string;
          byte_size: number;
          vision_image_id: string | null;
          created_at: string;
          expires_at: string;
        }>(
          `select message_id, ordinal, mime_type, sha256, file_path, byte_size, vision_image_id,
                  created_at, expires_at
             from chat_message_images where chat_id = $1 and message_id = any($2)`,
          [chatId, toCopy.map((m) => m.message_id)],
        );
        for (const image of copiedImages) {
          await session.query(
            `insert into chat_message_images
               (message_id, chat_id, user_id, ordinal, mime_type, sha256, file_path, byte_size,
                vision_image_id, created_at, expires_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              idMap.get(image.message_id),
              newChatId,
              userId,
              image.ordinal,
              image.mime_type,
              image.sha256,
              image.file_path,
              image.byte_size,
              image.vision_image_id,
              image.created_at,
              image.expires_at,
            ],
          );
        }

        // Only sync points whose restore-point message was actually copied come along — this is
        // what keeps the new branch from inheriting a "key idea" digest describing something that
        // happened after the point it branched from.
        const copiedIds = new Set(toCopy.map((m) => m.message_id));
        const syncPoints = await session.query<{ sync_id: string; ordinal: number; last_message_id: string }>(
          'select sync_id, ordinal, last_message_id from chat_sync_points where chat_id = $1 order by ordinal',
          [chatId],
        );
        const eligible = syncPoints.filter((sp) => copiedIds.has(sp.last_message_id));

        const syncIdMap = new Map<string, string>();
        for (const sp of eligible) {
          const [inserted] = await session.query<{ sync_id: string }>(
            `insert into chat_sync_points (chat_id, user_id, ordinal, last_message_id) values ($1, $2, $3, $4)
             returning sync_id`,
            [newChatId, userId, sp.ordinal, idMap.get(sp.last_message_id)],
          );
          syncIdMap.set(sp.sync_id, inserted!.sync_id);
        }

        if (eligible.length > 0) {
          const oldSyncIds = eligible.map((sp) => sp.sync_id);
          const chunks = await session.query<{
            chunk_id: string;
            sync_id: string;
            ordinal: number;
            content: string;
            summary: string;
          }>(
            'select chunk_id, sync_id, ordinal, content, summary from chat_chunks where sync_id = any($1)',
            [oldSyncIds],
          );
          for (const c of chunks) {
            const [inserted] = await session.query<{ chunk_id: string }>(
              `insert into chat_chunks (chat_id, sync_id, user_id, ordinal, content, summary)
               values ($1, $2, $3, $4, $5, $6)
               returning chunk_id`,
              [newChatId, syncIdMap.get(c.sync_id), userId, c.ordinal, c.content, c.summary],
            );
            // A fork copies a chunk's vectors as they are — same text, same spaces, no re-embedding.
            // The new chunk id is the only thing that changed.
            await session.query(
              `insert into embeddings (subject_kind, subject_id, space_id, user_id, vector)
               select 'chat_chunk', $1, space_id, $2, vector
                 from embeddings
                where subject_kind = 'chat_chunk' and subject_id = $3`,
              [inserted!.chunk_id, userId, c.chunk_id],
            );
          }

          const entries = await session.query<{ sync_id: string; topic_key: string; content: string }>(
            'select sync_id, topic_key, content from chat_memory_entries where chat_id = $1 and sync_id = any($2)',
            [chatId, oldSyncIds],
          );
          for (const e of entries) {
            await session.query(
              `insert into chat_memory_entries (chat_id, sync_id, user_id, topic_key, content) values ($1, $2, $3, $4, $5)`,
              [newChatId, syncIdMap.get(e.sync_id), userId, e.topic_key, e.content],
            );
          }
        }

        return toSessionRow(newRows[0]!);
      });
    },

    async archiveChat(userId, chatId) {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<SessionDbRow>(
          `update chat_sessions set archived_at = now(), updated_at = now() where chat_id = $1
           returning ${SESSION_COLUMNS}`,
          [chatId],
        );
        return rows[0] ? toSessionRow(rows[0]) : undefined;
      });
    },
  };
}
