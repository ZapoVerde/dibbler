-- Household membership: a real admin flag, an Access email per member, and the Cloudflare
-- Access settings that let the Users tab keep the edge policy in step.
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0097_user_admin_email.sql
-- (dibbler_admin, not dibbler_app — ALTER TABLE needs owner privileges dibbler_app was
-- deliberately never granted.)
--
-- --- is_admin grows teeth, private sections stop riding on it ---
-- 0085 introduced users.is_admin as "restrict household usage to these members". It is now the
-- household's admin role: may administer the deployment (the /v1/admin/* routes, once the caller
-- arrives through Cloudflare Access rather than the static admin key) and, as before, may see the
-- household usage report. The open-until-configured bootstrap rule is unchanged and applies to
-- both readings: while nobody is flagged every member is an admin, so a fresh install needs no
-- data step and a household can never lock itself out of its own admin surface.
--
-- The private Urge/Quotes sections used to read is_admin literally (`/v1/whoami`'s `flagged`).
-- Repurposing the column would silently hand those sections to every additional admin, which is
-- the opposite of what they are for. `private_sections` therefore becomes its own column, seeded
-- from today's is_admin values so no existing behaviour changes on cutover. It is deliberately
-- not part of the admin role: an admin need not see anyone's private sections, and the person who
-- does need not administer anything.
--
-- --- email: the Cloudflare Access identity, not an invite ---
-- `email` is the join key between a verified Cf-Access-Jwt-Assertion and a users row
-- (io/accessIdentity.ts). It grants nothing on its own: Cloudflare still has to admit the address
-- at the edge first (docs/principles.md §13 — a mapping from an already-verified identity to a
-- household member is household data, not bootstrap config, so it belongs here rather than in
-- DIBBLER_ACCESS_EMAILS).
--
-- Unique on lower(email) because the resolver compares case-insensitively; without that a
-- "Alice@Example.com" row could shadow "alice@example.com". Deliberately NOT normalized further —
-- Gmail's dot/plus aliases are not general Google-identity rules, and rewriting them would map two
-- distinct Workspace addresses onto one member.
--
-- email_synced_at records when this address was last confirmed present in the Cloudflare policy.
-- It is a "desired vs last pushed" marker, not a guarantee: a manual dashboard edit can always
-- make it stale, which is exactly what the Users tab's resync exists to fix.
--
-- The seeded `system` row (0049_prompt_stacks.sql) never authenticates, so it must never hold an
-- email or be flagged. Checked here rather than trusted to application code.
--
-- --- Cloudflare Access settings ---
-- account/app/policy ids are selectors, not secrets, so they live in orchestrator_settings and are
-- editable and readable from the Users tab (§12/§13). The API token is a secret and takes the
-- existing encrypted, write-only provider_credentials shape.

begin;

alter table users
  add column if not exists email text,
  add column if not exists email_synced_at timestamptz,
  add column if not exists private_sections boolean not null default false;

-- Seed the new private-sections column from what is_admin meant before this migration.
update users set private_sections = true where is_admin and user_id <> '00000000-0000-0000-0000-000000000000';

create unique index if not exists users_email_lower_unique
  on users (lower(email))
  where email is not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'users_email_system_row_check') then
    alter table users
      add constraint users_email_system_row_check
      check (user_id <> '00000000-0000-0000-0000-000000000000' or email is null);
  end if;
end $$;

comment on column users.is_admin is
  'Household admin: may administer the deployment and see household-wide usage. While nobody is flagged, every member is an admin (open until configured).';
comment on column users.private_sections is
  'May open the private Urge/Quotes sections. Independent of is_admin — a privacy flag on the person, not a permission on the role.';
comment on column users.email is
  'Verified Cloudflare Access identity this member logs in as. Grants nothing on its own: Cloudflare must also admit the address.';

-- provider_credentials: one new secret name for the Cloudflare Access API token.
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
  'ntfy_topic',
  'cloudflare_access_api_token'
));

-- orchestrator_settings: three new non-secret selectors. Restated in full because the CHECK is
-- replaced wholesale (same shape as 0091).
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
  'cloudflare_access_policy_id'
));

commit;
