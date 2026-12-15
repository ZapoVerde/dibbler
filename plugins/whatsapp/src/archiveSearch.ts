/**
 * @file plugins/whatsapp/src/archiveSearch.ts
 * @stamp 2026-10-28
 * @architectural-role IO Wrapper — the archive's read path
 * @description
 * Search and thread paging, split from archiveStore.ts at the 300-line budget
 * (principles.md §10). Both statements carry `user_id = $1` in addition to RLS, so a missing
 * session scope fails closed as zero rows rather than leaking across users.
 *
 * Search is text-only today but hybrid-ready: messages are matched by their generated tsvector,
 * with `websearch_to_tsquery` giving quoted phrases and OR/negation without a query language. The
 * `$2 = ''` branch makes an empty query a recent-messages browse instead of an error.
 * whatsapp_media_extracts is joined by EXISTS now, so OCR/vision text becomes searchable the day
 * extraction lands, without changing this query. Bot-authored notifications are excluded by
 * default — they are the bridge talking to itself — and tombstones are excluded because a
 * withdrawn message should not match a search for what it used to say.
 *
 * `total` comes from count(*) over() so one round trip answers both "what matched" and "how many",
 * while the returned rows stay bounded by the tool's own limit.
 *
 * @api-declaration
 * searchMessages(db, userId, args) — ranked matches with snippets
 * getThread(db, userId, args) — chat metadata plus the most recent (or pre-`before`) messages
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { SearchArgs, ThreadArgs } from './archiveTypes.js';

const SEARCH = `
select m.message_id, m.chat_id, c.title as chat_title, c.kind as chat_kind,
       m.sender_jid, m.sender_name, m.from_me, m.sent_at, m.kind,
       m.body, m.caption, m.deleted_at,
       case when $2 = '' then left(coalesce(m.body, m.caption, ''), 240)
            else ts_headline('english'::regconfig, coalesce(m.body, m.caption, ''), q,
                   'StartSel=[, StopSel=], MaxFragments=2, MaxWords=24, MinWords=8')
       end as snippet,
       ts_rank(m.search, q) as rank,
       count(*) over() as total
from whatsapp_messages m
join whatsapp_chats c on c.chat_id = m.chat_id
cross join websearch_to_tsquery('english'::regconfig, $2) q
where m.user_id = $1
  and m.is_bot = false
  and m.deleted_at is null
  and ($2 = '' or m.search @@ q or exists (
        select 1 from whatsapp_media_extracts e
        where e.message_id = m.message_id and e.search @@ q))
  and ($3::uuid is null or m.chat_id = $3)
  and ($4::timestamptz is null or m.sent_at >= $4)
  and ($5::timestamptz is null or m.sent_at < $5)
order by rank desc, m.sent_at desc
limit $6`;

const THREAD = `
select m.message_id, m.wa_message_id, m.sender_jid, m.sender_name, m.from_me, m.sent_at,
       m.kind, m.body, m.caption, m.quoted_wa_message_id, m.deleted_at
from whatsapp_messages m
where m.user_id = $1
  and m.chat_id = $2
  and ($3::timestamptz is null or m.sent_at < $3)
order by m.sent_at desc
limit $4`;

const CHAT_BY_ID = `
select chat_id, wa_chat_id, kind, title, participant_count, last_message_at
from whatsapp_chats
where user_id = $1 and chat_id = $2`;

interface SearchRow {
  message_id: string;
  chat_id: string;
  chat_title: string | null;
  chat_kind: string;
  sender_jid: string | null;
  sender_name: string | null;
  from_me: boolean;
  sent_at: string;
  kind: string;
  body: string | null;
  caption: string | null;
  deleted_at: string | null;
  snippet: string;
  total: string;
}

export interface SearchHit {
  messageId: string;
  chatId: string;
  chatTitle: string | null;
  chatKind: string;
  senderName: string | null;
  senderJid: string | null;
  fromMe: boolean;
  sentAt: string;
  kind: string;
  body: string | null;
  caption: string | null;
  snippet: string;
}

export async function searchMessages(
  db: DbSession,
  userId: string,
  args: SearchArgs,
): Promise<{ results: SearchHit[]; total: number }> {
  const rows = await db.query<SearchRow>(SEARCH, [
    userId,
    args.query,
    args.chatId,
    args.since,
    args.until,
    args.limit,
  ]);

  return {
    results: rows.map((r) => ({
      messageId: r.message_id,
      chatId: r.chat_id,
      chatTitle: r.chat_title,
      chatKind: r.chat_kind,
      senderName: r.sender_name,
      senderJid: r.sender_jid,
      fromMe: r.from_me,
      sentAt: r.sent_at,
      kind: r.kind,
      body: r.body,
      caption: r.caption,
      snippet: r.snippet,
    })),
    total: rows.length > 0 ? Number(rows[0]!.total) : 0,
  };
}

interface ChatRow {
  chat_id: string;
  wa_chat_id: string;
  kind: string;
  title: string | null;
  participant_count: number | null;
  last_message_at: string | null;
}

interface ThreadRow {
  message_id: string;
  wa_message_id: string;
  sender_jid: string | null;
  sender_name: string | null;
  from_me: boolean;
  sent_at: string;
  kind: string;
  body: string | null;
  caption: string | null;
  quoted_wa_message_id: string | null;
  deleted_at: string | null;
}

export interface ThreadResult {
  chat: {
    chatId: string;
    waChatId: string;
    kind: string;
    title: string | null;
    participantCount: number | null;
    lastMessageAt: string | null;
  };
  messages: {
    messageId: string;
    senderName: string | null;
    senderJid: string | null;
    fromMe: boolean;
    sentAt: string;
    kind: string;
    body: string | null;
    caption: string | null;
    quotedWaMessageId: string | null;
    deleted: boolean;
  }[];
}

export async function getThread(
  db: DbSession,
  userId: string,
  args: ThreadArgs,
): Promise<ThreadResult | null> {
  const chats = await db.query<ChatRow>(CHAT_BY_ID, [userId, args.chatId]);
  const chat = chats[0];
  if (!chat) return null;

  const rows = await db.query<ThreadRow>(THREAD, [userId, args.chatId, args.before, args.limit]);

  return {
    chat: {
      chatId: chat.chat_id,
      waChatId: chat.wa_chat_id,
      kind: chat.kind,
      title: chat.title,
      participantCount: chat.participant_count,
      lastMessageAt: chat.last_message_at,
    },
    messages: rows.reverse().map((r) => ({
      messageId: r.message_id,
      senderName: r.sender_name,
      senderJid: r.sender_jid,
      fromMe: r.from_me,
      sentAt: r.sent_at,
      kind: r.kind,
      body: r.body,
      caption: r.caption,
      quotedWaMessageId: r.quoted_wa_message_id,
      deleted: r.deleted_at !== null,
    })),
  };
}
