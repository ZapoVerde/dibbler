-- Named grounding connections: the fourth model-provider family, alongside text (0075's
-- llm_connections), image (0075's image_connections) and Decision Models (0075's decision_models).
--
-- A grounding row is not a chat transport: its provider answers one research question with a
-- synthesized, cited answer (Gemini's Interactions API with the google_search tool), so it does
-- not become an LlmProfile and must not be a llm_connections.kind. It is a sibling table for the
-- same reason image_connections is one — a different family with its own call shape and its own
-- endpoint, not a variation of chat.
--
-- Deliberately no api_key_ciphertext column. Every kind here authenticates with the household's
-- shared provider credential in provider_credentials (gemini-grounding -> gemini_api_key,
-- widened by 0103), the same shape openrouter/deepseek/opencode-go use in llm_connections. That
-- keeps two rows (say Research (Flash) and Research (Argon)) sharing one Google key instead of
-- storing the same secret twice.
--
-- is_active is the single research default. A partial unique index rather than application code,
-- same invariant as llm_connections_one_active. The model is a column, not code, so moving from
-- Flash to Argon (or Flash-Lite) is an edit in Settings → Connections → Grounding, no deploy.
--
-- Applied by hand, same as every post-initdb migration:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0104_grounding_connections.sql

create table if not exists grounding_connections (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  kind       text not null check (kind in ('gemini-grounding')),
  model      text not null,
  is_active  boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists grounding_connections_one_active
  on grounding_connections (is_active) where is_active;
create index if not exists grounding_connections_name on grounding_connections (name);

grant select, insert, update, delete on grounding_connections to dibbler_app;
