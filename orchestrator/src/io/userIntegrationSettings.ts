/**
 * @file orchestrator/src/io/userIntegrationSettings.ts
 * @stamp 2026-11-07
 * @architectural-role IO Wrapper — per-user, non-secret integration configuration
 * @description
 * The readable sibling to io/userCredentials.ts (db/migrations/0099_user_integrations.sql).
 * A Google refresh token, a Notion token and a GitHub PAT are secrets: encrypted, write-only,
 * RLS-scoped. Which calendar to sync, which Notion data source to read, and the opaque Google sync
 * token are ordinary configuration (§13), so they live here instead and are returned to their
 * owner as plain values.
 *
 * Both tables carry `user_id` and the standard `user_scoped` RLS policy, so the boundary is
 * enforced by Postgres rather than by every caller remembering to filter: a session scoped to user
 * A cannot read or write user B's row even if it passes B's id.
 *
 * Deliberately no household fallback. A per-user integration with no row means "not configured
 * for this person", never "use the workspace's" — inheriting another member's calendar is exactly
 * the behaviour this table exists to remove.
 *
 * @api-declaration
 * USER_INTEGRATION_SETTING_KEYS — the closed vocabulary (mirrors 0099's CHECK)
 * UserIntegrationSetting — { key, value, updatedAt }
 * createUserIntegrationSettingsStore(db) -> UserIntegrationSettingsStore
 *   .get(userId, key) -> Promise<string | undefined>
 *   .set(userId, key, value) -> Promise<void>
 *   .delete(userId, key) -> Promise<void>
 *   .list(userId) -> Promise<UserIntegrationSetting[]>
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from './postgres.js';

export const USER_INTEGRATION_SETTING_KEYS = [
  'google_calendar_id',
  'google_calendar_sync_token',
  'notion_lists_data_source_id',
] as const;

export type UserIntegrationSettingKey = (typeof USER_INTEGRATION_SETTING_KEYS)[number];

/** A per-member integration key a plugin owns, declared on its `config` and registered at load
 *  (docs/extensions.md §2). Same shape as `AnySettingName`: keeps the core vocabulary's autocomplete
 *  while letting a plugin pass a key it registered itself. */
export type AnyUserIntegrationSettingKey = UserIntegrationSettingKey | (string & {});

export interface UserIntegrationSetting {
  key: AnyUserIntegrationSettingKey;
  value: string;
  updatedAt: string;
}

export interface UserIntegrationSettingsStore {
  get(userId: string, key: AnyUserIntegrationSettingKey): Promise<string | undefined>;
  set(userId: string, key: AnyUserIntegrationSettingKey, value: string): Promise<void>;
  delete(userId: string, key: AnyUserIntegrationSettingKey): Promise<void>;
  list(userId: string): Promise<UserIntegrationSetting[]>;
}

export function createUserIntegrationSettingsStore(db: PostgresClient): UserIntegrationSettingsStore {
  return {
    async get(userId, key) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<{ value: string }>(
          'select value from user_integration_settings where user_id = $1 and key = $2',
          [userId, key],
        ),
      );
      return rows[0]?.value;
    },

    async set(userId, key, value) {
      await db.withUserScope(userId, (session) =>
        session.query(
          `insert into user_integration_settings (user_id, key, value, updated_at)
           values ($1, $2, $3, now())
           on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
          [userId, key, value],
        ),
      );
    },

    async delete(userId, key) {
      await db.withUserScope(userId, (session) =>
        session.query('delete from user_integration_settings where user_id = $1 and key = $2', [userId, key]),
      );
    },

    async list(userId) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<{ key: UserIntegrationSettingKey; value: string; updated_at: string }>(
          'select key, value, updated_at from user_integration_settings where user_id = $1 order by key',
          [userId],
        ),
      );
      return rows.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at }));
    },
  };
}
