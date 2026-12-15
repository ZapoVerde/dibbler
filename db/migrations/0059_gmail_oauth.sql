-- Read-only Gmail integration (docs/spec.md §6.3's search/read slice) — widens
-- provider_credentials for the Gmail refresh token. The Gmail grant uses the same Web OAuth
-- client id/secret as Google Calendar (google_calendar_client_id / google_calendar_client_secret)
-- but keeps its own refresh token so a Gmail grant can be revoked without touching calendar sync.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0059_gmail_oauth.sql

alter table provider_credentials drop constraint provider_credentials_name_check;
alter table provider_credentials add constraint provider_credentials_name_check check (name in (
  'deepseek_api_key',
  'openrouter_api_key',
  'voyage_api_key',
  'notion_token',
  'cozi_ics_url',
  'outlook_ics_url',
  'brave_api_key',
  'google_calendar_client_secret',
  'google_calendar_refresh_token',
  'google_gmail_refresh_token',
  'ntfy_topic'
));
