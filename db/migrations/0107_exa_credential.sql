-- Widens provider_credentials for the Exa API key used by the grounding family's `exa` kind.
--
-- A shared household secret, same encrypted/write-only/closed-vocabulary shape as brave_api_key
-- and gemini_api_key. The Exa key is created at dashboard.exa.ai/api-keys; the free tier is $10
-- of credits per month (~2,000 /answer calls), so household research volume normally costs nothing.
--
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0107_exa_credential.sql

begin;

alter table provider_credentials drop constraint if exists provider_credentials_name_check;
alter table provider_credentials add constraint provider_credentials_name_check check (name in (
  'deepseek_api_key',
  'openrouter_api_key',
  'opendesign_api_key',
  'opencode_go_api_key',
  'voyage_api_key',
  'notion_token',
  'cozi_ics_url',
  'outlook_ics_url',
  'brave_api_key',
  'google_calendar_client_secret',
  'google_calendar_refresh_token',
  'google_gmail_refresh_token',
  'ntfy_topic',
  'cloudflare_access_api_token',
  'gemini_api_key',
  'exa_api_key'
));

commit;
