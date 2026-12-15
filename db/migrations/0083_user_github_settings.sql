-- Per-user GitHub write switch — applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0083_user_github_settings.sql
--
-- The GitHub connector started read-only on purpose (docs/spec.md §6.12). Writes are now a
-- per-user choice, not a household-wide one: a PAT belongs to one person, so the permission to
-- use it for writes belongs to that same person. Default false means a newly connected token can
-- only read until its owner explicitly opts in from Settings → Integrations → GitHub.
--
-- Deliberately not part of user_credentials: that table is the encrypted secret store (§12) and
-- every column there is either key material or a non-secret label for it. "May this account
-- write?" is ordinary user-scoped configuration (§13), so it gets its own plaintext table under
-- the same RLS policy rather than stretching the credential store's shape.

create table user_github_settings (
  user_id       uuid primary key references users(user_id) on delete cascade,
  write_enabled boolean not null default false,
  updated_at    timestamptz not null default now()
);

alter table user_github_settings enable row level security;
alter table user_github_settings force row level security;
create policy user_scoped on user_github_settings
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

grant select, insert, update, delete on user_github_settings to dibbler_app;
