-- Vision capture connections: the fifth model-provider family, alongside text (0075's
-- llm_connections), image generation (0075's image_connections), grounding (0104's
-- grounding_connections) and Decision Models (0075's decision_models).
--
-- Before this table, "which model reads an image" borrowed a *chat* connection: the Vision page and
-- read_image both stored `<llm-connection-id>:<model>` and resolved it through the text registry.
-- That was wrong in two ways. A row's purpose is chat, so editing it for chat silently changed what
-- reads receipts, and a vision reader could not be configured at all unless a chat row happened to
-- target it. Gemini 4 Neon is the case that makes the difference visible: it is not included in the
-- OpenCode Go subscription (the Go endpoint answers 400 "isn't included in OpenCode Go"), it is on
-- the pay-as-you-go Console endpoint, and it is the natural reader for a receipt. A family of its
-- own lets one row say "read with Neon, pay as you go" without touching the household's chat model.
--
-- Deliberately no api_key_ciphertext and no base_url. Every kind is a shared-credential kind and its
-- endpoint is canonical (io/visionConnections/policy.ts), so a row is name + kind + model and a key
-- rotation happens once in provider_credentials:
--
--   opencode-go -> opencode_go_api_key, https://opencode.ai/inference/go/openai/v1
--   opencode    -> opencode_go_api_key, https://opencode.ai/inference/openai/v1   (pay-as-you-go)
--   gemini      -> gemini_api_key,      https://generativelanguage.googleapis.com/v1beta/openai
--   openrouter  -> openrouter_api_key,  https://openrouter.ai/api/v1
--
-- `opencode` and `opencode-go` share one Console key on purpose: it is the same secret, and asking an
-- operator to paste it twice is how the two copies drift. Which plan pays for a request is the
-- endpoint's decision, not a stored field.
--
-- is_active is the single vision default: one row reads images unless the Vision page names another
-- explicitly. A partial unique index rather than application code, same invariant as
-- llm_connections_one_active. The model is a column, so moving from Argon to Neon is an edit in
-- Settings → Connections → Vision, no deploy.
--
-- Stored vision pointers (orchestrator_settings.vision_model_id / vision_fallback_model_id) keep the
-- "<id>:<model>" shape, but the left half is now a row here. Boot adoption rewrites pointers that
-- still name a chat connection, and clears ones naming a kind this family cannot serve, rather than
-- leaving a dead selection the page cannot explain.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0150_vision_connections.sql
-- Or: db/migrate.sh apply

begin;

create table if not exists vision_connections (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  kind       text not null check (kind in ('opencode-go', 'opencode', 'gemini', 'openrouter')),
  model      text not null,
  is_active  boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists vision_connections_one_active
  on vision_connections (is_active) where is_active;
create index if not exists vision_connections_name on vision_connections (name);

comment on table vision_connections is
  'Named vision readers: one active row reads uploaded images and read_image calls. Kind selects the canonical endpoint and the shared provider credential, so no key is stored here.';

grant select, insert, update, delete on vision_connections to dibbler_app;

commit;
