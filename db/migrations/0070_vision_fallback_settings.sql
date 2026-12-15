-- Extends the orchestrator_settings key vocabulary for the Vision tab.
--
-- vision_prompt / vision_model_id / vision_fallback_model_id are the page's editable state
-- (io/vision/visionConfig.ts). They must exist here as well as in SETTING_NAMES: the store's
-- `set()` inserts into a table whose CHECK constraint enumerates every allowed key, so adding a
-- key in TypeScript alone compiles fine and then fails at runtime with a constraint violation.
--
-- vision_fallback_model_id stores the empty string for "no fallback" rather than using a NULL,
-- because the store only reads back strings and clearing to '' keeps the row shape uniform.
--
-- opencode_session_id is a UUID generated once per install and sent as `x-opencode-session` to
-- OpenCode Go, which rejects requests without it and uses it for routing and prompt caching. It is
-- a stable identifier, not a credential, so it belongs here rather than in provider_credentials.
--
-- Full list repeated (not appended to) because the constraint is replaced wholesale.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0070_vision_fallback_settings.sql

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
  -- Vision tab
  'vision_prompt',
  'vision_model_id',
  'vision_fallback_model_id',
  'opencode_session_id'
));
