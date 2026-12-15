-- Widens orchestrator_settings for the chat fallback connection used by llmGate's circuit
-- breaker: if the active text connection fails with a capacity/quota error, the gated provider
-- tries this named connection instead of failing the turn.
--
-- A selector, not a secret (§13): a connection id, read live by io/llm/fallbackProvider.ts on the
-- first failure of a turn, so changing it in Settings → Connections → Defaults needs no restart.
-- Empty/unset means "no fallback", and the primary's error surfaces as before.
--
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0105_chat_fallback_connection.sql

begin;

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
  'opencode_session_id',
  'private_sections_password',
  'cloudflare_account_id',
  'cloudflare_access_app_id',
  'cloudflare_access_policy_id',
  'fallback_llm_connection_id'
));

commit;
