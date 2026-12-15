-- Per-user Gmail, Google Calendar and Notion (docs/spec.md §6.3/§6.4/§6.7).
--
-- Before this, those three integrations were household-wide: one refresh token in
-- provider_credentials, one client built at boot, and an *_owner_user_id setting saying whose data
-- it was. That made a personal mailbox and calendar reachable by every household member — any
-- member's search_email searched the owner's inbox, and any member's "shared" event was pushed
-- into the owner's real Google Calendar.
--
-- The fix is the same boundary io/userCredentials.ts already established for GitHub: the token is
-- per user, encrypted at rest, RLS-scoped, and write-only from every API surface. A member cannot
-- read or replace another member's row even if a route is buggy. There is deliberately no admin
-- route over this table.
--
-- The OAuth *client* (the Google Cloud app id/secret) stays household configuration in
-- orchestrator_settings/provider_credentials: it identifies the application, not a person. Only
-- the refresh token moves.
--
-- Non-secret per-user configuration (which calendar, which Notion data source, the Google sync
-- token) goes in user_integration_settings rather than user_credentials: §12 keeps secrets and
-- ordinary configuration in different shapes, and this one is readable.
--
-- Apply by hand to an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0099_user_integrations.sql

begin;

-- Widen the closed vocabulary. Existing household rows for these names are left in
-- provider_credentials untouched: they are simply no longer read by any code path, and an operator
-- can delete them once every member has re-connected. Not deleting them here keeps this migration
-- reversible and avoids destroying a working credential during cutover.
alter table user_credentials drop constraint if exists user_credentials_name_known;
alter table user_credentials add constraint user_credentials_name_known check (name in (
  'github_token',
  'google_gmail_refresh_token',
  'google_calendar_refresh_token',
  'notion_token'
));

-- Per-user, non-secret configuration for an integration. Same RLS shape as user_credentials, and
-- the same closed vocabulary so a typo cannot silently create a setting nothing ever reads.
create table if not exists user_integration_settings (
  user_id    uuid not null references users(user_id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key),
  constraint user_integration_settings_key_known check (key in (
    'google_calendar_id',
    'google_calendar_sync_token',
    'notion_lists_data_source_id'
  ))
);

alter table user_integration_settings enable row level security;
alter table user_integration_settings force row level security;
create policy user_scoped on user_integration_settings
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

grant select, insert, update, delete on user_integration_settings to dibbler_app;

commit;
