-- Widens provider_credentials' closed name vocabulary to cover the Google AI Studio API key used
-- by plugins/web's grounded research tool (Grounding with Google Search).
--
-- Deliberately a separate name from an LLM connection's key: the research tool calls Gemini's
-- Interactions API with the google_search tool, and grounding is billed against the key's own
-- project (5,000 free search requests/month shared across Gemini 3+ models, then $14/1,000). A
-- household can therefore point research at a different project from the one serving chat without
-- moving either. Same encrypted, write-only, closed-vocabulary shape as brave_api_key
-- (docs/principles.md §12).
--
-- Applied by hand, same as 0008/0016/0095/0097:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0103_gemini_research_credential.sql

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
  'gemini_api_key'
));

commit;
