-- Admin-managed connection registry (ported from BigImagine's llm_connections /
-- image_connections shape).
--
-- Why this replaces the env-defined DIBBLER_LLM_PROFILES map: a named connection is runtime
-- config that changes far more often than the rest of the deployment (docs/principles.md §13),
-- and the old shape could only be edited by changing .env and redeploying. The DB rows also carry
-- the pieces a real connection needs to be more than "a provider name": which credential model it
-- uses, whether it accepts images, and OpenRouter's provider routing.
--
-- Secrets remain write-only (docs/principles.md §12). A row using a shared provider credential
-- (openrouter/deepseek/opendesign/opencode-go) stores no key at all; only anthropic and
-- openai-compatible rows carry their own encrypted api_key_ciphertext.
--
-- is_active is the single chat default. It is enforced by a partial unique index rather than
-- trusting application code to keep the "exactly one" invariant. Image connections use the same
-- shape scoped per purpose, so a household can default background, portrait, and background-removal
-- renders independently (BigImagine's image_connections_one_active_per_purpose).
--
-- Applied by hand, same as every post-initdb migration:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0075_connection_registry.sql

create table if not exists llm_connections (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  kind               text not null check (kind in (
                       'anthropic', 'openai-compatible', 'openrouter', 'deepseek',
                       'opendesign', 'opencode-go'
                     )),
  model              text not null,
  api_key_ciphertext text,
  base_url           text,
  supports_vision    boolean not null default false,
  provider_order     jsonb,
  allow_fallbacks    boolean not null default true,
  quantizations      jsonb,
  is_active          boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint llm_connections_credential_shape check (
    case kind
      when 'anthropic' then api_key_ciphertext is not null and length(api_key_ciphertext) > 0
      when 'openai-compatible' then api_key_ciphertext is not null and length(api_key_ciphertext) > 0
      else api_key_ciphertext is null
    end
  )
);

create unique index if not exists llm_connections_one_active on llm_connections (is_active) where is_active;
create index if not exists llm_connections_name on llm_connections (name);

grant select, insert, update, delete on llm_connections to dibbler_app;

create table if not exists image_connections (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  kind               text not null check (kind in (
                       'runware', 'fal-ai', 'pollinations', 'comfyui', 'openai-images'
                     )),
  model              text not null,
  api_key_ciphertext text,
  base_url           text,
  width              integer not null default 1344,
  height             integer not null default 768,
  sampling_steps     integer not null default 30,
  cfg_scale          numeric not null default 7.0,
  sampler_name       text,
  purpose            text not null default 'background' check (purpose in ('background', 'portrait', 'bgrm')),
  is_active          boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint image_connections_credential_shape check (
    case kind
      when 'comfyui' then true
      else api_key_ciphertext is not null and length(api_key_ciphertext) > 0
    end
  )
);

create unique index if not exists image_connections_one_active_per_purpose on image_connections (purpose) where is_active;
create index if not exists image_connections_purpose on image_connections (purpose, name);

grant select, insert, update, delete on image_connections to dibbler_app;

-- Decision Models grow a second shape: a native OpenRouter Decisions row keeps provider +
-- model; an llm-connection row points at a named text connection (stable id) and inherits its
-- credential and transport. The existing seeded Luna row is the native shape.
alter table decision_models
  add column if not exists connection_id uuid references llm_connections(id) on delete set null;

alter table decision_models drop constraint if exists decision_models_provider_check;
alter table decision_models add constraint decision_models_provider_check
  check (provider in ('openrouter-decisions', 'llm-connection'));

alter table decision_models drop constraint if exists decision_models_connection_shape;
alter table decision_models add constraint decision_models_connection_shape check (
  (provider = 'openrouter-decisions' and connection_id is null)
  or (provider = 'llm-connection' and connection_id is not null)
);

-- The household default Decision Model. Unset means "the first saved model", matching the
-- pre-registry fallback the email classifier used. A feature-specific selector still wins over it.
-- Deliberately after the key-vocabulary update below: inserting before the constraint allows the
-- key fails on any database whose old constraint predates it (caught on first live apply).

alter table orchestrator_settings drop constraint if exists orchestrator_settings_key_check;
alter table orchestrator_settings add constraint orchestrator_settings_key_check check (key in (
  'active_llm_profile',
  'active_llm_model',
  'household_timezone',
  'calendar_owner_user_id',
  'mask_work_calendar',
  'notion_owner_user_id',
  'notion_lists_data_source_id',
  'google_calendar_client_id',
  'google_calendar_owner_user_id',
  'google_calendar_id',
  'google_calendar_sync_token',
  'default_recipe_servings',
  'llm_vision_capable_profiles',
  'ntfy_server_url',
  'notifications_enabled',
  'agent_routines_enabled',
  'agent_routine_max_runs_per_day',
  'agent_routine_max_tokens_per_day',
  'agent_routines_disabled_reason',
  'chat_memory_profile',
  'chat_memory_connection_mode',
  'chat_memory_connection_id',
  'chat_memory_live_window_pairs',
  'chat_memory_sync_every_pairs',
  'chat_memory_digest_horizon_pairs',
  'chat_memory_chunk_summary_prompt',
  'chat_memory_distill_prompt',
  'chat_memory_household_memory_prompt',
  'canon_recall_top_k',
  'canon_extraction_prompt',
  'email_classifier_prompt',
  'email_classifier_decision_model_id',
  'default_decision_model_id',
  'vision_prompt',
  'vision_model_id',
  'vision_fallback_model_id',
  'vision_connection_id',
  'vision_model',
  'vision_fallback_connection_id',
  'vision_fallback_model',
  'opencode_session_id'
));

-- Now that the key vocabulary permits it, seed the household default (first saved model).
insert into orchestrator_settings (key, value)
select 'default_decision_model_id', id::text
from decision_models
order by created_at
limit 1
on conflict (key) do nothing;
