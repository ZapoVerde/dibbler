-- Per-user encrypted credentials (GitHub personal access token first) — applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0074_user_credentials.sql
-- (dibbler_admin, not dibbler_app — CREATE TABLE needs owner/superuser privileges dibbler_app
-- was deliberately never granted.)
--
-- Deliberately a *per-user* sibling to provider_credentials, not a widening of it. A GitHub PAT
-- grants access to one person's repositories, so it must never be shared household-wide the way
-- an LLM/Notion/Brave key is: user A's token must be unreachable from user B's session
-- (docs/principles.md §4). provider_credentials has no user_id and is RLS-exempt by design;
-- this table carries user_id and gets the standard user_scoped policy, so Postgres itself — not
-- application code — enforces the boundary.
--
-- Same closed-vocabulary discipline as provider_credentials.name (§12): `name` is a CHECKed
-- vocabulary, widened by a later migration when a new per-user secret arrives, never an open
-- text column. Values stay encrypted at rest via io/fieldCipher.ts and are write-only from every
-- admin surface — "configured" and `updated_at` are all a caller can ever read back.

create table user_credentials (
  user_id    uuid not null references users(user_id),
  name       text not null,
  ciphertext text not null,
  -- Non-secret display label (e.g. the GitHub login the token belongs to). Per §12, config that
  -- only identifies behavior stays visible: the Settings panel may show "connected as octocat"
  -- while the token itself remains write-only.
  label      text,
  updated_at timestamptz not null default now(),
  primary key (user_id, name),
  constraint user_credentials_name_known check (name in ('github_token'))
);

alter table user_credentials enable row level security;
alter table user_credentials force row level security;
create policy user_scoped on user_credentials
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

grant select, insert, update, delete on user_credentials to dibbler_app;
