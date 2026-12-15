-- Adds Google Gemini as a shared-credential text-connection kind.
--
-- Same shape as openrouter/deepseek/opencode-go: the row stores provider + model only, and the
-- household's encrypted `gemini_api_key` (db/migrations/0103) is resolved at use time. That is
-- deliberate — the grounding family already uses that key, so the agent and research share one
-- rotation point instead of two copies of the same secret. The canonical chat endpoint is Gemini's
-- OpenAI-compatible base, which the existing openai-compatible adapter speaks, so no new transport
-- branch is needed; rowMapping maps this kind onto it with the canonical base URL.
--
-- `llm_connections_credential_shape` needs no change: its ELSE branch already requires a null
-- api_key_ciphertext for every kind that is not anthropic/openai-compatible.
--
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0106_gemini_connection_kind.sql

begin;

alter table llm_connections drop constraint if exists llm_connections_kind_check;
alter table llm_connections add constraint llm_connections_kind_check check (kind in (
  'anthropic',
  'openai-compatible',
  'openrouter',
  'deepseek',
  'opendesign',
  'opencode-go',
  'gemini'
));

commit;
