-- Adds opencode_go_api_key to the provider credential vocabulary.
--
-- OpenCode Go (https://opencode.ai/inference/go/openai/v1) is reachable with a Console-issued API
-- key, so it fits the same write-only, encrypted-at-rest shape as the other three LLM keys — an
-- operator pastes it in Settings → Credentials and can never read it back (§12). Without this row
-- the Connections panel has no field to paste into: that table is rendered from
-- CREDENTIAL_NAMES, and it is mirrored here by a CHECK constraint, so the two have to move together
-- or the insert fails at runtime.
--
-- Not a secret, and deliberately NOT added: the Go session/org headers. Those are identifiers
-- (principles.md §12), and the orchestrator generates the session id itself into
-- orchestrator_settings.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0071_opencode_go_credential.sql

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
  'ntfy_topic'
));
