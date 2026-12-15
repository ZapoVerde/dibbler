-- Full-resolution images attached to a chat message, kept for 30 days.
--
-- Before this, an image attached in chat existed only inside the request that carried it:
-- server/httpServer.ts spliced the bytes onto the copy of history handed to runTurn and stored
-- nothing, so the next turn could not see the photo at all. 0046_chat_message_thumbnails.sql
-- persisted a 160px preview for display and explicitly never replayed it — the model went blind
-- one turn later, which is the bug this table fixes.
--
-- Rows here are metadata only. Bytes live on disk under DIBBLER_CHAT_IMAGE_DIR, content-addressed
-- by SHA-256 through the same io/vision/imageStore.ts the Vision ledger uses, so the same photo
-- attached twice writes one file. Postgres stays free of multi-megabyte blobs for the same reason
-- 0046 gives.
--
-- Deliberately a SEPARATE directory and volume from the Vision ledger's /app/content/vision:
--   * these images are disposable working context, not the canonical record (principles §1);
--   * backup.sh tars the documents volume, and these are explicitly not meant to be backed up.
-- The Vision ledger's own image_path still points into its own store, unaffected by this table.
--
-- expires_at is set by the column default, not by application code, so the 30-day window holds
-- even if a future caller forgets it. io/chatSessions.ts's getChat/loadChatImages filter on it, so
-- an expired row is invisible the moment it lapses; the periodic sweep in
-- orchestrator/chatThumbnailRetention.ts deletes the rows and prunes files by mtime.
--
-- A file is deleted by age (mtime), never by reference count: imageStore.save() rewrites the file
-- on every use, so mtime is "last time anyone attached this exact photo", which is the correct
-- question when two users share one content-addressed file. If nothing has used it in 30 days,
-- neither row is live either.
--
-- Cascade deletes on message_id and chat_id mean editing, truncating, deleting a message or
-- deleting a chat needs no image-specific cleanup.
--
-- NOTE ON NUMBERING: this is 0082 because main already carries 0079_analysis.sql,
-- 0080_chat_turns.sql and 0081_receipt_line_idempotency.sql. It was written as 0079 and moved
-- twice as those landed; take the next free number after 0081 for anything new.
--
-- Apply by hand, same as 0003-0078:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0082_chat_message_images.sql

create table chat_message_images (
  image_id   uuid primary key default gen_random_uuid(),
  message_id uuid not null references chat_messages(message_id) on delete cascade,
  chat_id    uuid not null references chat_sessions(chat_id) on delete cascade,
  user_id    uuid not null references users(user_id), -- denormalized so RLS applies directly
  ordinal    smallint not null default 0,             -- attachment order on the message, 0-based
  mime_type  text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  -- Content-addressed identity and the store-relative path it resolves to. The path is stored
  -- rather than recomputed so the fan-out layout stays io/vision/imageStore.ts's business, not
  -- this table's or its readers'.
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  file_path  text not null,
  -- Base64 length would be 4/3 of this; the replay budget counts base64 characters, so storing the
  -- decoded size and multiplying at read time keeps one source of truth.
  byte_size  integer not null check (byte_size > 0),
  -- The Vision ledger row this image was transcribed into, once read_image has run on it. Null
  -- means "attached but not transcribed" — the normal state for a screenshot the model only has
  -- to look at. Set-null on delete rather than cascade: dropping a ledger row must never delete
  -- the chat attachment it was derived from (the image is the durable thing here, §1 in reverse).
  vision_image_id uuid references vision_images(image_id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days'
);

create index chat_message_images_by_chat on chat_message_images (chat_id, message_id, ordinal);
create index chat_message_images_expiry on chat_message_images (expires_at);

alter table chat_message_images enable row level security;
alter table chat_message_images force row level security;
create policy user_scoped on chat_message_images
  using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

-- Written once and read; there is no legitimate in-place update (a different image is a different
-- row). 0002's `alter default privileges` already grants UPDATE on every new table in public, so
-- this is not a lock against it — io/chatImages.ts simply only ever issues the coalesce on
-- vision_image_id. Same reasoning as chat_message_thumbnails.
grant select, insert, delete on chat_message_images to dibbler_app;
