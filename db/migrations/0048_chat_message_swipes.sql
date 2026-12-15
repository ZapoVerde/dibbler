-- Message variants ("swipes"): the alternate versions of one chat_messages row, plus the pointer that
-- says which one the message row currently mirrors — applied by hand, same as 0004/0009/0036/0047:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0048_chat_message_swipes.sql
-- (dibbler_admin, not dibbler_app — CREATE TABLE needs owner privileges dibbler_app was
-- deliberately never granted.)
--
-- Why a side table instead of appending a new message row per variant? A variant is not a new turn.
-- chat_messages stays the canonical transcript: forks, rolling memory summarization, prompt history
-- and getChat all read the message row and only ever see the active variant's content/reasoning.
-- A separate row per variant would make every consumer (history trimming, title generation, the
-- turn's own "last persisted message" dedupe) treat discarded text as part of the conversation.
--
-- The invariant, which io/chatMessageVariants.ts is the only writer of:
--   * chat_messages.content / .reasoning always mirror the row named by active_swipe_id. Only the
--     active copy is ever read by getChat, a fork, or prompt history.
--   * A message with no swipe rows is simply canonical: its own content is the only version.
--   * The first regeneration or in-place edit stashes the row's current content/reasoning as
--     swipe #0 (ordered by created_at, swipe_id), then writes the new content as the active swipe.
--     Editing again appends another swipe; nothing is ever rewritten in place.
--   * Swipes are variants, not history that is resent. Cycling prev/next only repoints
--     active_swipe_id and copies that variant back onto the message row — it never creates a new
--     message, and it never changes the transcript's length or ordering.
--
-- Cascade shape: message_id cascades from chat_messages, so deleting a message, truncating a chat
-- or deleting the chat removes its variants with no separate cleanup path (the same self-healing
-- shape 0036's sync points and 0046's thumbnails use). user_id is denormalized so the standard
-- direct RLS policy applies without a join (0004/0009 precedent). active_swipe_id is on delete set
-- null only so a stray swipe delete can't orphan the pointer; nothing in the app deletes one swipe
-- individually.
--
-- Index is (message_id, created_at): every read is "all variants of these messages, in order",
-- nothing queries a swipe by itself.

create table if not exists chat_message_swipes (
  swipe_id   uuid primary key default gen_random_uuid(),
  message_id uuid not null references chat_messages(message_id) on delete cascade,
  user_id    uuid not null references users(user_id), -- denormalized so RLS applies directly, no join needed
  content    text not null,
  reasoning  text,
  created_at timestamptz not null default now()
);

create index if not exists chat_message_swipes_by_message on chat_message_swipes (message_id, created_at);

alter table chat_message_swipes enable row level security;
alter table chat_message_swipes force row level security;
-- Dropped first so a hand re-run of this file is a no-op rather than a "policy already exists" error.
drop policy if exists user_scoped on chat_message_swipes;
create policy user_scoped on chat_message_swipes
  using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

grant select, insert, update, delete on chat_message_swipes to dibbler_app;

-- No grant/RLS changes for the message column: chat_messages' own user_scoped policy and table
-- grant already cover every column (0047 precedent). Nullable on purpose — null is exactly "this
-- message is still canonical, no variant has ever been minted."
alter table chat_messages add column if not exists active_swipe_id uuid
  references chat_message_swipes(swipe_id) on delete set null;
