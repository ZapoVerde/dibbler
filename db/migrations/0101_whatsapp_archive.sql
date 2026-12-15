-- Read-only WhatsApp archive: a searchable copy of one member's own messages, fed by that member's
-- bridge in bridge/whatsapp/. Apply by hand against an existing database:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0101_whatsapp_archive.sql
--
-- Per member, not per household. Every table carries user_id and forced RLS because a WhatsApp
-- account belongs to a person: one member's archive must be unreachable from another's session,
-- and there is no shared or fallback account. `dibbler_agent` is deliberately granted nothing —
-- these are other people's messages, not a corpus another member's SQL agent may query.
--
-- This is deliberately a separate corpus from notes/documents, not folded into either. The rows
-- are other people's words, captured rather than authored, and they must never enter the notes
-- taxonomy, household memory, or ambient chat context. Retrieval is an explicit tool call.
--
-- Message text is stored in plaintext rather than through io/fieldCipher.ts, for one reason: the
-- generated `search` column needs readable text to build a tsvector, and an encrypted column
-- cannot be full-text indexed. That matches chat_messages (0009), which is also plaintext. The
-- protection boundary is therefore RLS + disk + the encrypted backup, not the field cipher; the
-- same key-holder caveat as §12 applies to anyone who can read the database or its backups.
--
-- No media bytes and no mediaKey are stored. A media message keeps its metadata and caption only
-- (the phone remains the byte store); `media_state` records whether extraction was skipped,
-- available, or expired at ingest time. whatsapp_media_extracts is the forward-compatible home for
-- transient OCR/vision/document text — the bytes are discarded after extraction, so `text` and
-- `summary` are the only durable artefacts.
--
-- whatsapp_links stores a shared link's preview title/description (WhatsApp already sends both in
-- the message payload), so a shared article is searchable by headline without fetching it.
--
-- `is_bot` marks the bridge's own self-chat notifications. They are stored for completeness but
-- excluded from search by default, so the bot's own chatter never pollutes a query.

begin;

create table if not exists whatsapp_chats (
  chat_id           uuid primary key default gen_random_uuid(),
  user_id           uuid not null references users(user_id) on delete cascade,
  wa_chat_id        text not null,                 -- WhatsApp JID: number@s.whatsapp.net or ...@g.us
  kind              text not null default 'dm' check (kind in ('dm', 'group', 'self', 'other')),
  title             text,
  participant_count integer,
  last_message_at   timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (user_id, wa_chat_id)
);

create table if not exists whatsapp_messages (
  message_id             uuid primary key default gen_random_uuid(),
  user_id                uuid not null references users(user_id) on delete cascade,
  chat_id                uuid not null references whatsapp_chats(chat_id) on delete cascade,
  wa_message_id          text not null,
  sender_jid             text,
  sender_name            text,
  from_me                boolean not null default false,
  sent_at                timestamptz not null,
  kind                   text not null default 'text'
                           check (kind in ('text', 'image', 'video', 'document', 'voice', 'sticker', 'system', 'other')),
  body                   text,
  caption                text,
  quoted_wa_message_id   text,
  media_mime             text,
  media_file_name        text,
  media_size_bytes       bigint,
  media_duration_seconds integer,
  media_state            text check (media_state in ('skipped', 'available', 'expired')),
  is_bot                 boolean not null default false,
  deleted_at             timestamptz,
  edited_at              timestamptz,
  ingested_at            timestamptz not null default now(),
  search                 tsvector generated always as (
                           to_tsvector('english'::regconfig,
                             coalesce(body, '') || ' ' || coalesce(caption, ''))
                         ) stored,
  unique (user_id, wa_message_id)
);

create table if not exists whatsapp_media_extracts (
  extract_id  uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id) on delete cascade,
  message_id  uuid not null references whatsapp_messages(message_id) on delete cascade,
  kind        text not null check (kind in ('ocr', 'vision', 'document')),
  text        text,
  summary     text,
  structured  jsonb,
  model       text,
  created_at  timestamptz not null default now(),
  search      tsvector generated always as (
                to_tsvector('english'::regconfig,
                  coalesce(text, '') || ' ' || coalesce(summary, ''))
              ) stored,
  unique (message_id, kind)
);

create table if not exists whatsapp_links (
  link_id     uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id) on delete cascade,
  message_id  uuid not null references whatsapp_messages(message_id) on delete cascade,
  url         text not null,
  title       text,
  description text,
  created_at  timestamptz not null default now(),
  unique (message_id, url)
);

create index if not exists whatsapp_chats_by_user_last
  on whatsapp_chats (user_id, last_message_at desc nulls last);
create index if not exists whatsapp_messages_by_chat_sent
  on whatsapp_messages (chat_id, sent_at);
create index if not exists whatsapp_messages_by_user_sent
  on whatsapp_messages (user_id, sent_at desc);
create index if not exists whatsapp_messages_search
  on whatsapp_messages using gin (search);
create index if not exists whatsapp_media_extracts_search
  on whatsapp_media_extracts using gin (search);
create index if not exists whatsapp_links_by_message
  on whatsapp_links (message_id);

do $$
declare
  t text;
begin
  foreach t in array array['whatsapp_chats', 'whatsapp_messages', 'whatsapp_media_extracts', 'whatsapp_links']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists user_scoped on %I', t);
    execute format(
      'create policy user_scoped on %I using (user_id = app_current_user_id()) with check (user_id = app_current_user_id())',
      t
    );
    execute format('grant select, insert, update, delete on %I to dibbler_app', t);
    -- No grant to dibbler_agent on purpose (see the header). Do not add one when copying this
    -- pattern to a future table; agent SQL is a household-visible surface.
  end loop;
end $$;

commit;
