-- Private sections password: the privacy prompt in front of Urge and Quotes on a shared desktop.
--
-- Urge and Quotes are the reflection tools most likely to be seen over a shoulder, so the Habits
-- and Goals workspace can hide them from everyone except a flagged account (users.is_admin, 0085)
-- and, on a wide screen, ask for a password before revealing them. This key stores that password.
--
-- Same posture as BigImagine's screen-lock password (db/migrations/0050_screen_lock_settings.sql
-- there, ScreenLockOverlay.tsx): it is a privacy shield for an unattended/shared screen, not a
-- capability. Possessing it grants nothing the household API key / Access identity has not already
-- granted — the quotes table is already RLS-scoped to its owner, so no other member can read these
-- rows through the API either way. It is therefore plaintext and read back in full, not a write-only
-- secret (docs/principles.md §12). Empty (the default) means "ask for no password"; the flag
-- gate on who may see the sections still applies.
--
-- Deliberately not a per-user row: it is the household's shared screen lock, the same way the
-- existing screen-lock password is one value for the whole install.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0086_private_sections.sql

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
  'private_sections_password'
));
