/**
 * @file plugins/whatsapp/src/archiveStore.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — the archive's write path
 * @description
 * Owns every statement that changes the archive. No reasoning lives here: the tool validates
 * arguments (archiveTypes.ts) and the LLM decides when to call it (principles.md §2); this
 * module only moves rows. The read path is archiveSearch.ts, split out at the 300-line budget
 * (principles.md §10) along the obvious seam: writes here, reads there.
 *
 * Every statement carries `user_id = $1` explicitly in addition to RLS, so a missing session
 * scope fails closed as zero rows rather than leaking across users.
 *
 * Ingest is idempotent on (user_id, wa_message_id): the bridge retries webhooks and re-sends a
 * batch after a network failure, so the same message arriving twice must not duplicate a row. An
 * edited message updates body/caption and stamps edited_at; a revoke arrives as `deleted` with no
 * body and stamps deleted_at, keeping the row (and its position in the thread) rather than
 * removing it — the archive is a record of what was said, including that it was withdrawn.
 *
 * @api-declaration
 * ingestMessages(db, userId, messages) — upserts chats, messages and link previews
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { IngestMessage } from './archiveTypes.js';

const CHAT_UPSERT = `
insert into whatsapp_chats (user_id, wa_chat_id, kind, title, participant_count, last_message_at)
values ($1, $2, $3, $4, $5, $6)
on conflict (user_id, wa_chat_id) do update set
  kind = excluded.kind,
  title = coalesce(excluded.title, whatsapp_chats.title),
  participant_count = coalesce(excluded.participant_count, whatsapp_chats.participant_count),
  last_message_at = greatest(whatsapp_chats.last_message_at, excluded.last_message_at),
  updated_at = now()
returning chat_id`;

const MESSAGE_UPSERT = `
insert into whatsapp_messages (
  user_id, chat_id, wa_message_id, sender_jid, sender_name, from_me, sent_at, kind,
  body, caption, quoted_wa_message_id, media_mime, media_file_name, media_size_bytes,
  media_duration_seconds, media_state, is_bot, deleted_at
) values (
  $1, $2, $3, $4, $5, $6, $7, $8,
  $9, $10, $11, $12, $13, $14,
  $15, $16, $17, case when $18::boolean then now() else null end
)
on conflict (user_id, wa_message_id) do update set
  body = excluded.body,
  caption = excluded.caption,
  media_state = coalesce(excluded.media_state, whatsapp_messages.media_state),
  is_bot = excluded.is_bot,
  deleted_at = coalesce(excluded.deleted_at, whatsapp_messages.deleted_at),
  edited_at = case
    when whatsapp_messages.body is distinct from excluded.body
      and whatsapp_messages.deleted_at is null
      and excluded.deleted_at is null
      then now()
    else whatsapp_messages.edited_at
  end
returning message_id`;

const LINK_INSERT = `
insert into whatsapp_links (user_id, message_id, url, title, description)
values ($1, $2, $3, $4, $5)
on conflict (message_id, url) do update set
  title = coalesce(excluded.title, whatsapp_links.title),
  description = coalesce(excluded.description, whatsapp_links.description)`;

export interface IngestResult {
  stored: number;
  chats: number;
}

export async function ingestMessages(
  db: DbSession,
  userId: string,
  messages: IngestMessage[],
): Promise<IngestResult> {
  const chatIds = new Map<string, string>();
  const chatLastAt = new Map<string, string>();

  for (const m of messages) {
    const iso = m.sentAt.toISOString();
    const previous = chatLastAt.get(m.chat.waChatId);
    if (!previous || iso > previous) chatLastAt.set(m.chat.waChatId, iso);
  }

  for (const m of messages) {
    if (chatIds.has(m.chat.waChatId)) continue;
    const rows = await db.query<{ chat_id: string }>(CHAT_UPSERT, [
      userId,
      m.chat.waChatId,
      m.chat.kind,
      m.chat.title,
      m.chat.participantCount,
      chatLastAt.get(m.chat.waChatId) ?? m.sentAt.toISOString(),
    ]);
    chatIds.set(m.chat.waChatId, rows[0]!.chat_id);
  }

  for (const m of messages) {
    const chatId = chatIds.get(m.chat.waChatId)!;
    const rows = await db.query<{ message_id: string }>(MESSAGE_UPSERT, [
      userId,
      chatId,
      m.waMessageId,
      m.senderJid,
      m.senderName,
      m.fromMe,
      m.sentAt.toISOString(),
      m.kind,
      m.deleted ? null : m.body,
      m.deleted ? null : m.caption,
      m.quotedWaMessageId,
      m.mediaMime,
      m.mediaFileName,
      m.mediaSizeBytes,
      m.mediaDurationSeconds === null ? null : Math.round(m.mediaDurationSeconds),
      m.mediaState,
      m.isBot,
      m.deleted,
    ]);
    if (m.link) {
      await db.query(LINK_INSERT, [userId, rows[0]!.message_id, m.link.url, m.link.title, m.link.description]);
    }
  }

  return { stored: messages.length, chats: chatIds.size };
}
