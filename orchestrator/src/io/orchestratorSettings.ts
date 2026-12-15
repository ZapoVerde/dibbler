/**
 * @file orchestrator/src/io/orchestratorSettings.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — DB-backed deployment-wide orchestrator settings
 * @description
 * Backs orchestrator_settings (db/migrations/0010_orchestrator_settings.sql,
 * 0015_settings_owner_ids.sql, 0018_google_calendar_oauth.sql) — the plaintext
 * counterpart to providerCredentials.ts's encrypted store. Same fixed-vocabulary, no-RLS,
 * deployment-wide shape, but values here are never secret (a connection profile/model/timezone
 * *name*, not an API key), so get() can just hand the plaintext back — unlike
 * providerCredentials.ts, this store is meant to be read back and displayed, not only reported as
 * "configured".
 *
 * workspace_timezone (an IANA zone name, e.g. "America/New_York") is read fresh on every chat
 * turn (server/httpServer.ts's handleChatCompletions, via util/dateContext.ts) rather than baked
 * into anything at boot — changing it takes effect immediately, no restart needed, since it's just
 * interpolated into a system message per request.
 *
 * calendar_owner_user_id/mask_work_calendar (plugins/calendar) are boot-time — each is read once
 * when the client or background job it configures is constructed, with its legacy
 * DIBBLER_*-prefixed env var as the fallback when unset in the DB (docs/principles.md §13).
 * Neither is a secret (§12) — get() hands the plaintext back for the same reason workspace_timezone
 * does.
 *
 * `notion_owner_user_id` and `notion_lists_data_source_id` are gone from the list. They predate
 * per-member connections (0099): the token and data source are per member now, so the deployment
 * settings had no readers left. Dropping them from this vocabulary means a stray write fails loudly
 * rather than reviving a setting nothing consults — and the rows themselves are still declared in
 * plugins/notion's purge, so an install that wants them gone can remove them.
 *
 * google_calendar_client_id/google_calendar_owner_user_id/google_calendar_id (io/googleCalendar.ts,
 * plugins/calendar) are the same boot-time, not-a-secret shape — an OAuth client id is visible in
 * the consent URL anyway, an owning user id and a calendar id are just selectors. No legacy env
 * fallback for these (the OAuth flow is new, there's no pre-Settings-tab deployment to keep
 * working). google_calendar_sync_token is different in kind but still not a secret — Google's
 * incremental-sync bookmark (plugins/calendar/src/googleSync.ts), read/written on every poll
 * rather than once at boot, cleared and rebuilt via a full resync if Google ever reports it
 * expired (410).
 *
 * default_recipe_servings is the deployment-wide default target serving count ("always show
 * recipes scaled for 6") — plugins/recipes/src/scaleRecipeTool.ts reads it live on every
 * scale_recipe call that omits an explicit target_servings, same live-read shape as
 * workspace_timezone, so a Settings-tab change takes effect on the next scale, no restart. Not a
 * secret — a number, not a credential.
 *
 * active_llm_profile/active_llm_model/llm_vision_capable_profiles are retained only for the
 * one-time seed of the DB-backed connection registry (db/migrations/0075). Runtime vision
 * capability is `llm_connections.supports_vision`, and the active connection is
 * `llm_connections.is_active`; nothing reads these three keys after the seed.
 *
 * ntfy_server_url (plugins/notifications) is the URL the orchestrator itself posts to — not a
 * secret (§12), just a selector, same reasoning as google_calendar_id. Deliberately the internal
 * container address (http://ntfy:80), not the public hostname the phone app uses; the orchestrator
 * and ntfy share a Docker network, so its own sends never need to leave it. notifications_enabled is
 * the deployment kill switch for send_push_notification: read live on every call, same no-restart
 * shape as workspace_timezone, so turning notifications off from the Settings tab takes effect
 * immediately rather than needing a redeploy. Unset (falsy) by default — the tool stays quiet
 * until an operator explicitly opts in, same caution as any other best-effort plugin gate.
 *
 * agent_routines_enabled (db/migrations/0035_agent_routine_dispatch.sql) is the deployment kill
 * switch for scheduled_jobs' 'agent_routine' dispatch (orchestrator/src/orchestrator/
 * agentRoutineDispatch.ts) — read live before every dispatch, same no-restart shape as
 * notifications_enabled, and the literal same value both a Settings-tab manual toggle and
 * io/llm/llmGate.ts's own household-cap breach reaction write to. Unset (falsy) by default, same
 * caution as notifications_enabled. agent_routine_max_runs_per_day/agent_routine_max_tokens_per_day
 * are the deployment-wide rolling-24h caps llmGate.ts checks alongside each job's own per-job
 * caps (scheduled_jobs.max_runs_per_day/max_tokens_per_day); unset means "use the conservative
 * built-in default" (llmGate.ts's own constants), not "unlimited". agent_routines_disabled_reason
 * is set alongside agent_routines_enabled whenever the switch flips itself off, so Settings can
 * show *why* rather than a bare toggle — same "state plus reason" shape as scheduled_jobs'
 * capped_reason.
 *
 * chat_memory_profile/chat_memory_live_window_pairs/chat_memory_sync_every_pairs/
 * chat_memory_chunk_summary_prompt/chat_memory_distill_prompt/chat_memory_memory_prompt
 * (docs/chat-memory.md, orchestrator/src/orchestrator/chatMemorySync.ts) are read live on every
 * sync tick, same no-restart shape as workspace_timezone — mirrors SillyTavern-Canonize's own
 * "Connections & Prompts" settings panel: an install connection override for the sync pipeline's
 * classification calls (unset = the active connection, same fallback a chat's own params.profile
 * uses), two timing knobs in turn-pairs (Canonize's own unit), and a "default + bespoke" override
 * per prompt — unset or empty means "use the built-in default" (each io/chatMemory/*.ts module
 * exports its own DEFAULT_* constant), a non-empty value overrides it entirely. There is no
 * separate "reset" operation: writing '' is how Settings clears an override back to the default.
 *
 * @api-declaration
 * SETTING_NAMES — the fixed vocabulary (mirrors 0010's CHECK constraint)
 * createOrchestratorSettingsStore(db) -> OrchestratorSettingsStore
 *   .get(key) -> Promise<string | undefined> — the stored value, or undefined if never set
 *   .set(key, value) -> Promise<void> — upsert
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from './postgres.js';

/**
 * The zone a deployment is assumed to be in before anyone sets `workspace_timezone`.
 *
 * UTC is a deliberate non-guess, not a default guess at where an install is. It is the only value
 * that keeps a date well-defined without pretending to know something we do not, and it is wrong in
 * a *visible* way: a person in Perth who has never opened Settings sees times eight hours out and
 * goes and sets the zone. A hardcoded regional default fails silently in the other direction — it
 * looks right to whoever lives there and is wrong for everyone else, which is how `Australia/Perth`
 * came to be scattered across nine files as if it were a fact about the software.
 *
 * This is exported so a package that needs the same fallback imports it instead of spelling a zone
 * of its own. A package whose *own subject* has a timezone (the school a portal belongs to) does not
 * use this — that is a property of the school, configured by the deployment, not an install default.
 */
export const DEFAULT_HOUSEHOLD_TIMEZONE = 'UTC';

export const SETTING_NAMES = [
  'active_llm_profile',
  'active_llm_model',
  'workspace_timezone',
  'calendar_owner_user_id',
  'mask_work_calendar',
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
  'chat_memory_chunk_summary_prompt',
  'chat_memory_distill_prompt',
  'chat_memory_memory_prompt',
  'default_decision_model_id',
  'vision_prompt',
  'vision_model_id',
  'vision_fallback_model_id',
  'vision_connection_id',
  'vision_model',
  'vision_fallback_connection_id',
  'vision_fallback_model',
  'fallback_llm_connection_id',
  'fallback_grounding_connection_id',
  'opencode_session_id',
  'private_sections_password',
  'private_sections_idle_minutes',
  'irc_server',
  'irc_port',
  'irc_tls',
  'irc_nick',
  'irc_channel',
  'irc_search_command',
  'irc_direct_search_command',
  'irc_line_template',
  'irc_dcc_sender',
  'irc_first_words',
  'cloudflare_account_id',
  'cloudflare_access_app_id',
  'cloudflare_access_policy_id',
] as const;
export type SettingName = (typeof SETTING_NAMES)[number];

/** A setting key that a plugin owns, declared on its `info.settingKeys` and registered at load
 *  (orchestrator/src/orchestrator/keyRegistry.ts, db/migrations/0113). `SettingName | (string & {})`
 *  keeps autocomplete and the compile-time check for the core vocabulary while letting a plugin pass
 *  a key it registered itself, without widening SettingName (which would lose both). */
export type AnySettingName = SettingName | (string & {});

export interface OrchestratorSettingsStore {
  get(key: AnySettingName): Promise<string | undefined>;
  set(key: AnySettingName, value: string): Promise<void>;
  /** Remove a setting. Used by the plugin purge path (docs/modularity.md §11) so a purged package
   *  leaves no stale value behind for a reinstall to inherit. Returns whether a row existed. */
  delete(key: AnySettingName): Promise<boolean>;
}

export function createOrchestratorSettingsStore(db: PostgresClient): OrchestratorSettingsStore {
  return {
    async get(key) {
      const rows = await db.withSystemScope((session) =>
        session.query<{ value: string }>('select value from orchestrator_settings where key = $1', [key]),
      );
      return rows[0]?.value;
    },

    async set(key, value) {
      await db.withSystemScope((session) =>
        session.query(
          `insert into orchestrator_settings (key, value, updated_at) values ($1, $2, now())
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
          [key, value],
        ),
      );
    },

    async delete(key) {
      const rows = await db.withSystemScope((session) =>
        session.query<{ key: string }>(
          'delete from orchestrator_settings where key = $1 returning key',
          [key],
        ),
      );
      return rows.length > 0;
    },
  };
}
