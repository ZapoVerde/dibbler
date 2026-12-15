/**
 * @file orchestrator/src/io/chatSessions/sessions.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat session list/create/get/update/delete
 * @description
 * The session-row half of the chat-session store, split out of io/chatSessions.ts. Every query
 * runs inside db.withUserScope(userId, ...) so RLS scopes everything — a chat_id belonging to
 * another user is simply invisible, not "forbidden."
 *
 * listChats' search is plain ILIKE over the session title OR any of its messages' content — the
 * same approach the Open WebUI reference uses (no vectors anywhere in its chat search either),
 * just against normalized rows instead of a JSON blob.
 *
 * getChat reads the session and its messages in one transaction and hands the message rows to
 * messages.ts's shapeMessages, so history and the edit/swipe responses share one read shape.
 * updateChat treats an undefined patch key as "leave alone" and an explicit null as "clear", and
 * always bumps updated_at.
 *
 * touchChat is shared with the swipe slice: every in-place write that actually changes what the
 * chat says bumps its freshness timestamp, so the sidebar's updated_at ordering keeps meaning
 * "most recently changed conversation". It is called inside the same transaction as the write and
 * never for a no-op edit or a cycle that hit the end of the variant list.
 *
 * @api-declaration
 * createSessionSlice(db) -> { listChats, createChat, getChat, updateChat, deleteChat } — the
 *   ChatSessionStore slice.
 * touchChat(session, chatId) — bumps updated_at inside the caller's transaction.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from '../postgres.js';
import { MESSAGE_COLUMNS, type MessageRow } from '../chatMessageVariants.js';
import { shapeMessages } from './messages.js';
import { SESSION_COLUMNS, toSessionRow, type SessionDbRow } from './model.js';
import type { ChatSessionStore } from './types.js';

/** Every in-place write that actually changes what the chat says bumps its freshness timestamp, so
 *  the sidebar's updated_at ordering keeps meaning "most recently changed conversation". Called
 *  inside the same transaction as the write; never for a no-op edit or a cycle that hit the end of
 *  the variant list. */
export async function touchChat(session: DbSession, chatId: string): Promise<void> {
  await session.query('update chat_sessions set updated_at = now() where chat_id = $1', [chatId]);
}

export function createSessionSlice(
  db: PostgresClient,
): Pick<ChatSessionStore, 'listChats' | 'createChat' | 'getChat' | 'updateChat' | 'deleteChat'> {
  return {
    async listChats(userId, opts = {}) {
      return db.withUserScope(userId, async (session) => {
        const clauses: string[] = [];
        const params: unknown[] = [];
        if (opts.search) {
          params.push(`%${opts.search}%`);
          const q = `$${params.length}`;
          clauses.push(
            `(title ilike ${q} or exists (
               select 1 from chat_messages m where m.chat_id = chat_sessions.chat_id and m.content ilike ${q}
             ))`,
          );
        }
        if (opts.folderId) {
          params.push(opts.folderId);
          clauses.push(`folder_id = $${params.length}`);
        }
        const where = clauses.length > 0 ? `where ${clauses.join(' and ')}` : '';
        const rows = await session.query<{ chat_id: string; title: string; folder_id: string | null; updated_at: string }>(
          `select chat_id, title, folder_id, updated_at from chat_sessions ${where} order by updated_at desc`,
          params,
        );
        return rows.map((r) => ({ chatId: r.chat_id, title: r.title, folderId: r.folder_id, updatedAt: r.updated_at }));
      });
    },

    async createChat(userId, init = {}) {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<SessionDbRow>(
          `insert into chat_sessions (user_id, title, folder_id, prompt_stack_id)
           values ($1, coalesce($2, 'New chat'), $3,
                   (select default_prompt_stack_id from users where user_id = $1))
           returning ${SESSION_COLUMNS}`,
          [userId, init.title ?? null, init.folderId ?? null],
        );
        return toSessionRow(rows[0]!);
      });
    },

    async getChat(userId, chatId, opts = {}) {
      return db.withUserScope(userId, async (session) => {
        const sessions = await session.query<SessionDbRow>(
          `select ${SESSION_COLUMNS} from chat_sessions where chat_id = $1`,
          [chatId],
        );
        if (!sessions[0]) return undefined;
        const messages = await session.query<MessageRow>(
          `select ${MESSAGE_COLUMNS} from chat_messages where chat_id = $1 order by created_at, message_id`,
          [chatId],
        );
        return {
          session: toSessionRow(sessions[0]),
          messages: await shapeMessages(session, chatId, messages, opts.includeThumbnails !== false),
        };
      });
    },

    async updateChat(userId, chatId, patch) {
      return db.withUserScope(userId, async (session) => {
        const sets: string[] = ['updated_at = now()'];
        const params: unknown[] = [chatId];
        if (patch.title !== undefined) {
          params.push(patch.title);
          sets.push(`title = $${params.length}`);
        }
        if (patch.folderId !== undefined) {
          params.push(patch.folderId);
          sets.push(`folder_id = $${params.length}`);
        }
        if (patch.params !== undefined) {
          params.push(JSON.stringify(patch.params));
          sets.push(`params = $${params.length}::jsonb`);
        }
        if (patch.toolNames !== undefined) {
          params.push(patch.toolNames);
          sets.push(`tool_names = $${params.length}`);
        }
        if (patch.promptStackId !== undefined) {
          params.push(patch.promptStackId);
          sets.push(`prompt_stack_id = $${params.length}`);
        }
        if (patch.canvasNoteId !== undefined) {
          params.push(patch.canvasNoteId);
          sets.push(`canvas_note_id = $${params.length}`);
        }
        const rows = await session.query<SessionDbRow>(
          `update chat_sessions set ${sets.join(', ')} where chat_id = $1 returning ${SESSION_COLUMNS}`,
          params,
        );
        return rows[0] ? toSessionRow(rows[0]) : undefined;
      });
    },

    async deleteChat(userId, chatId) {
      return db.withUserScope(userId, async (session) => {
        // Chat chunks cascade with the session, but `embeddings` has no FK it could cascade through
        // (subject_id is polymorphic). Remove their vectors in the same transaction so a deleted
        // chat does not leave rows that no subject can ever join back to.
        await session.query(
          `delete from embeddings
            where subject_kind = 'chat_chunk'
              and subject_id in (select chunk_id from chat_chunks where chat_id = $1)`,
          [chatId],
        );
        const rows = await session.query<{ chat_id: string }>(
          'delete from chat_sessions where chat_id = $1 returning chat_id',
          [chatId],
        );
        return rows.length > 0;
      });
    },
  };
}
