-- Living chat backdrop: a per-chat library of visual themes, chosen from the conversation.
--
-- Why
-- ---
-- A chat can already carry a fixed tint (theme/backdrops.css). This adds the other half of the
-- Vistalyze idea: a cheap decision model notices that the visual setting changed, a text call names
-- and describes the new theme, and the household's active background image connection paints it.
-- The image is decorative, but the rows that describe it are per-member data, so they live in
-- Postgres under the same user_scoped policy as every other chat table.
--
-- `chat_themes` is the library; `chat_sessions` names the current theme and the cursor. The cursor
-- is an assistant-message timestamp, not an id: the worker asks "is there a newer assistant row
-- than the one I last considered?", which is stable across edits and regenerations and needs no
-- extra join. A null cursor means the next tick should look at the chat's latest assistant message
-- (the first theme after enabling, or after a re-enable).
--
-- `image_path` is store-relative, never a provider URL: Runware returns a CDN URL that expires, and
-- a backdrop that silently 404s a week later is worse than no backdrop. Bytes live under
-- DIBBLER_CHAT_IMAGE_DIR/themes through io/vision/imageStore.ts, the same content-addressed store
-- chat attachments use; the image route reads them under the caller's scope.
--
-- Status is a tiny two-write state machine: insert `pending` as soon as a theme is chosen, patch to
-- `ready` with the path once the bytes are on disk, or `failed` with a short error. A theme whose
-- image failed is still selectable by name; the picker shows the failure rather than hiding it.
--
-- `theme_enabled` is off by default. The worker reads it before every tick, so a chat that has
-- never opted in costs nothing beyond the scheduler's one indexed query.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0130_chat_themes.sql
-- Or, once the ledger is up to date: db/migrate.sh apply

begin;

create table chat_themes (
  theme_id    uuid primary key default gen_random_uuid(),
  chat_id     uuid not null references chat_sessions(chat_id) on delete cascade,
  user_id     uuid not null references users(user_id), -- denormalized so RLS applies directly
  -- Stable slug used by the classifier's choice keys. A theme is looked up by key, so a rename
  -- never strands the image or the current pointer.
  theme_key   text not null check (theme_key ~ '^[a-z0-9-]{1,64}$'),
  name        text not null,
  -- For the decision model: "does this conversation match this theme?"
  description text not null,
  -- For the image model: the scene sentence the fixed style template is wrapped around.
  scene       text not null,
  -- The store-relative path once the bytes exist; null while pending or after a failure.
  image_path  text,
  status      text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  last_error  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (chat_id, theme_key)
);

create index chat_themes_by_chat on chat_themes (chat_id, created_at);

alter table chat_themes enable row level security;
alter table chat_themes force row level security;
create policy user_scoped on chat_themes
  using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

grant select, insert, update, delete on chat_themes to dibbler_app;

alter table chat_sessions
  add column theme_enabled boolean not null default false,
  add column theme_id uuid references chat_themes(theme_id) on delete set null,
  -- The created_at of the newest assistant message this chat's worker has considered. Null means
  -- "look at the latest one", which is what enabling the feature should do immediately.
  add column theme_last_message_at timestamptz,
  -- The last worker failure, shown in the picker. Cleared on a successful tick.
  add column theme_error text;

commit;
