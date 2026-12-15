-- The key registry: settings and credential names become data, not a CHECK constraint.
--
-- Why this exists
-- ---------------
-- `orchestrator_settings.key`, `provider_credentials.name`, `user_credentials.name` and
-- `user_integration_settings.key` were each a closed `CHECK (name in (...))` vocabulary living in a
-- core migration. Adding a domain setting therefore meant editing a *core* file and restating the
-- entire list — 15 separate rewrites of orchestrator_settings' list and 12 of provider_credentials'.
-- A plugin could not own its own setting name. That is the one real seam that stopped a plugin being
-- additive.
--
-- This migration keeps the property the CHECK bought (a typo fails loudly instead of silently
-- writing a row nothing ever reads) but moves the authority from core source into a table:
--
--   setting_keys(key, owner)            <- orchestrator_settings.key       references setting_keys
--   credential_names(name, owner)       <- provider_credentials.name      references credential_names
--   user_credential_names(name, owner)  <- user_credentials.name          references user_credential_names
--   user_integration_setting_keys(key, owner) <- user_integration_settings.key
--
-- `owner` is a plugin id (e.g. 'calendar', 'irc') or 'core' for the orchestrator's own names. It is
-- informational: it answers "who is this for?" without adding a permission model. A plugin upserts
-- its own names at boot (orchestrator/src/orchestrator/keyRegistry.ts, called from loadPlugins), so
-- adding a setting is now one INSERT from the plugin's own module — no core edit, no migration.
--
-- The seed below is the exact union of every name in the live vocabularies and the TypeScript
-- constants (orchestrator/src/io/orchestratorSettings.ts, providerCredentials.ts,
-- userCredentials.ts, userIntegrationSettings.ts). Seeding before adding the foreign keys is what
-- lets the constraint swap succeed on an existing database with rows in these tables.
--
-- Deliberately NOT RLS-scoped: these are deployment capability metadata, not household data, in the
-- same class as `applied_migrations`. The app role needs INSERT/UPDATE to register plugin names at
-- boot and reads them back through the foreign keys; nothing here is per-user.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0113_key_registry.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

-- ---------------------------------------------------------------------------------------------
-- The four registry tables
-- ---------------------------------------------------------------------------------------------

create table if not exists setting_keys (
  key        text primary key,
  owner      text not null default 'core',
  created_at timestamptz not null default now()
);

create table if not exists credential_names (
  name       text primary key,
  owner      text not null default 'core',
  created_at timestamptz not null default now()
);

create table if not exists user_credential_names (
  name       text primary key,
  owner      text not null default 'core',
  created_at timestamptz not null default now()
);

create table if not exists user_integration_setting_keys (
  key        text primary key,
  owner      text not null default 'core',
  created_at timestamptz not null default now()
);

comment on table setting_keys is
  'Every valid orchestrator_settings.key. The app role inserts a plugin''s names at boot (keyRegistry.ts); orchestrator_settings.key references this.';
comment on table credential_names is
  'Every valid provider_credentials.name. provider_credentials.name references this.';
comment on table user_credential_names is
  'Every valid user_credentials.name (the per-member secrets). user_credentials.name references this.';
comment on table user_integration_setting_keys is
  'Every valid user_integration_settings.key (per-member non-secret integration config).';

-- ---------------------------------------------------------------------------------------------
-- Seed: settings (union of the live CHECK vocabulary and SETTING_NAMES)
-- ---------------------------------------------------------------------------------------------

insert into setting_keys (key, owner) values
  ('active_llm_model','core'),
  ('active_llm_profile','core'),
  ('agent_routine_max_runs_per_day','core'),
  ('agent_routine_max_tokens_per_day','core'),
  ('agent_routines_disabled_reason','core'),
  ('agent_routines_enabled','core'),
  ('calendar_owner_user_id','calendar'),
  ('canon_extraction_prompt','core'),
  ('canon_recall_top_k','core'),
  ('chat_memory_chunk_summary_prompt','chat-memory'),
  ('chat_memory_connection_id','chat-memory'),
  ('chat_memory_connection_mode','chat-memory'),
  ('chat_memory_digest_horizon_pairs','chat-memory'),
  ('chat_memory_distill_prompt','chat-memory'),
  ('chat_memory_household_memory_prompt','chat-memory'),
  ('chat_memory_live_window_pairs','chat-memory'),
  ('chat_memory_profile','chat-memory'),
  ('chat_memory_sync_every_pairs','chat-memory'),
  ('cloudflare_access_app_id','core'),
  ('cloudflare_access_policy_id','core'),
  ('cloudflare_account_id','core'),
  ('default_decision_model_id','core'),
  ('default_recipe_servings','recipes'),
  ('fallback_grounding_connection_id','core'),
  ('fallback_llm_connection_id','core'),
  ('google_calendar_client_id','calendar'),
  ('google_calendar_id','calendar'),
  ('google_calendar_owner_user_id','calendar'),
  ('google_calendar_sync_token','calendar'),
  ('household_timezone','core'),
  ('llm_vision_capable_profiles','core'),
  ('mask_work_calendar','calendar'),
  ('notifications_enabled','notifications'),
  ('notion_lists_data_source_id','lists'),
  ('notion_owner_user_id','lists'),
  ('ntfy_server_url','notifications'),
  ('opencode_session_id','core'),
  ('private_sections_password','core'),
  ('vision_connection_id','core'),
  ('vision_fallback_connection_id','core'),
  ('vision_fallback_model','core'),
  ('vision_fallback_model_id','core'),
  ('vision_model','core'),
  ('vision_model_id','core'),
  ('vision_prompt','core')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Seed: household credentials (union of the live CHECK vocabulary and CREDENTIAL_NAMES)
-- ---------------------------------------------------------------------------------------------

insert into credential_names (name, owner) values
  ('brave_api_key','web'),
  ('cloudflare_access_api_token','core'),
  ('cozi_ics_url','calendar'),
  ('deepseek_api_key','core'),
  ('exa_api_key','core'),
  ('gemini_api_key','core'),
  ('google_calendar_client_secret','calendar'),
  ('google_calendar_refresh_token','calendar'),
  ('notion_token','lists'),
  ('ntfy_topic','notifications'),
  ('opencode_go_api_key','core'),
  ('opendesign_api_key','core'),
  ('openrouter_api_key','core'),
  ('outlook_ics_url','calendar'),
  ('voyage_api_key','core')
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Seed: per-member credentials and integration settings
-- ---------------------------------------------------------------------------------------------

insert into user_credential_names (name, owner) values
  ('github_token','github'),
  ('google_calendar_refresh_token','calendar'),
  ('google_gmail_refresh_token','email'),
  ('notion_token','lists')
on conflict (name) do nothing;

insert into user_integration_setting_keys (key, owner) values
  ('google_calendar_id','calendar'),
  ('google_calendar_sync_token','calendar'),
  ('notion_lists_data_source_id','lists')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Swap every CHECK for a foreign key
-- ---------------------------------------------------------------------------------------------

-- orchestrator_settings
alter table orchestrator_settings drop constraint if exists orchestrator_settings_key_check;
alter table orchestrator_settings
  add constraint orchestrator_settings_key_fk foreign key (key) references setting_keys(key);

-- provider_credentials
alter table provider_credentials drop constraint if exists provider_credentials_name_check;
alter table provider_credentials
  add constraint provider_credentials_name_fk foreign key (name) references credential_names(name);

-- user_credentials
alter table user_credentials drop constraint if exists user_credentials_name_known;
alter table user_credentials
  add constraint user_credentials_name_fk foreign key (name) references user_credential_names(name);

-- user_integration_settings
alter table user_integration_settings drop constraint if exists user_integration_settings_key_known;
alter table user_integration_settings
  add constraint user_integration_settings_key_fk
  foreign key (key) references user_integration_setting_keys(key);

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
-- The app role registers plugin-contributed names at boot (keyRegistry.ts) through
-- withSystemScope. It already has INSERT/UPDATE/DELETE here through 0002's schema-wide default
-- privileges (ALTER DEFAULT PRIVILEGES ... TO dibbler_app); these grants are stated explicitly so
-- the dependency is visible in the file that introduces the tables, rather than inherited silently.
grant select, insert, update on setting_keys to dibbler_app;
grant select, insert, update on credential_names to dibbler_app;
grant select, insert, update on user_credential_names to dibbler_app;
grant select, insert, update on user_integration_setting_keys to dibbler_app;

-- Deliberately NO grant to dibbler_agent. 0042_agent_role.sh's boundary is that the agent gets
-- nothing on provider_credentials/orchestrator_settings/users; these registry tables name those
-- same capabilities, so they follow the same rule rather than becoming a side channel that reports
-- which credentials the household has configured. The agent reads household data, not deployment
-- configuration.

commit;
