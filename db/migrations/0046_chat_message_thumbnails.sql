-- Small, persisted previews of images a user attached to a chat message — applied by hand, same as
-- 0004/0009/0011/0013/0032/etc:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0046_chat_message_thumbnails.sql
-- (dibbler_admin, not dibbler_app — CREATE TABLE needs owner privileges dibbler_app was
-- deliberately never granted.)
--
-- Why not a column on chat_messages? A turn can carry up to openai.ts's MAX_IMAGES_PER_TURN (4)
-- images, and each thumbnail is 10-20 KB of WebP/JPEG — a side table keeps the hot
-- `select ... from chat_messages` in getChat free of binary payloads and gives the 30-day sweep a
-- precise row to delete (the message itself must survive; its text is the actual transcript).
--
-- Why store thumbnails at all, when full images are still per-turn only? The thumbnail is a visual
-- receipt for what was attached, not a second copy of the image: it is client-downscaled before it
-- ever reaches this table, never replayed to the LLM, and expires on its own. The full-resolution
-- bytes still live only in the request that carried them (util/attachmentContext.ts).
--
-- expires_at is set at insert time by the column default, not by application code, so the 30-day
-- window is enforced even if a future caller forgets it. io/chatSessions.ts's getChat also filters
-- on it, so an expired row is invisible immediately; the periodic sweep in
-- orchestrator/chatThumbnailRetention.ts is only what actually reclaims the space. Forks copy the
-- original expires_at rather than restarting the clock — branching a chat must not extend how long
-- the photo it branched from is kept.
--
-- message_id/chat_id both cascade: editing or deleting a message, truncating a chat, or deleting a
-- chat already removes every derived row without a separate cleanup path (the same self-healing
-- shape 0037/0038 use). user_id is denormalized so RLS applies directly (0004 precedent), and
-- ordinal preserves the order the images were attached in.

create table chat_message_thumbnails (
  thumbnail_id uuid primary key default gen_random_uuid(),
  message_id   uuid not null references chat_messages(message_id) on delete cascade,
  chat_id      uuid not null references chat_sessions(chat_id) on delete cascade,
  user_id      uuid not null references users(user_id), -- denormalized so RLS applies directly, no join needed
  ordinal      smallint not null default 0, -- attachment order, 0-based
  mime_type    text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  bytes        bytea not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '30 days'
);

create index chat_message_thumbnails_by_chat on chat_message_thumbnails (chat_id, message_id);
create index chat_message_thumbnails_expiry on chat_message_thumbnails (expires_at);

alter table chat_message_thumbnails enable row level security;
alter table chat_message_thumbnails force row level security;
create policy user_scoped on chat_message_thumbnails using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

-- A thumbnail is written once and either read or deleted; there is no legitimate in-place update
-- (replacing an image means editing the message, which truncates and recreates it). 0002's
-- `alter default privileges` already grants UPDATE on every new table in public, so this is not a
-- lock against it — the store simply never issues an UPDATE here.
grant select, insert, delete on chat_message_thumbnails to dibbler_app;
