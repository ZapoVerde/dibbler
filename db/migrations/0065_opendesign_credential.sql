-- OpenDesign Cloud as a named LLM connection — widens provider_credentials for its API key.
-- OpenDesign exposes an OpenAI-compatible Chat Completions endpoint, so it needs no new wire
-- adapter: DIBBLER_LLM_PROFILES gets an "opendesign" profile with kind "openai-compatible" and
-- baseUrl https://amr-link.open-design.ai/v1. The key is a secret (docs/principles.md §12:
-- possessing it grants access on its own) — encrypted, write-only, and rotated from the Settings
-- tab like the DeepSeek/OpenRouter keys, not by editing .env.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0065_opendesign_credential.sql

alter table provider_credentials drop constraint provider_credentials_name_check;
alter table provider_credentials add constraint provider_credentials_name_check check (name in (
  'deepseek_api_key',
  'openrouter_api_key',
  'opendesign_api_key',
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
