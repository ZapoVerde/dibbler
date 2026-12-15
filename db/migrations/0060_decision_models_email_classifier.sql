-- Decision Models (docs/spec.md §6.3 read-only slice).
-- decision_models is household-wide, non-secret, and intentionally has no RLS: a model name is
-- not user data. Credentials stay in provider_credentials (openrouter_api_key); the OpenRouter
-- Decisions transport uses the shared key.
--
-- The email classifier that prompted this table moved to the Email package, which owns its two
-- tables now (the Email package's migrations). This file used to create `email_classifications`
-- as well; that block is gone, so a fresh install gets no mail tables until the package is
-- installed — the same split the School package made. A live deployment keeps its rows: nothing
-- here drops anything, and the migration is already recorded in the ledger.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0060_decision_models_email_classifier.sql

create table if not exists decision_models (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  provider   text not null check (provider in ('openrouter-decisions')),
  model      text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on decision_models to dibbler_app;

insert into decision_models (name, provider, model)
values ('Luna Decision', 'openrouter-decisions', 'openai/gpt-6-luna-decisions')
on conflict (name) do nothing;

alter table orchestrator_settings drop constraint orchestrator_settings_key_check;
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
  'chat_memory_live_window_pairs',
  'chat_memory_sync_every_pairs',
  'chat_memory_digest_horizon_pairs',
  'chat_memory_chunk_summary_prompt',
  'chat_memory_distill_prompt',
  'chat_memory_household_memory_prompt',
  'canon_recall_top_k',
  'canon_extraction_prompt'
));
