/**
 * @file orchestrator/src/io/userGithubSettings.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — per-user GitHub write preference
 * @description
 * The GitHub connector's write switch (db/migrations/0083_user_github_settings.sql). Kept
 * separate from io/userCredentials.ts on purpose: the token is a secret (§12), while "may this
 * person's token write?" is ordinary user-scoped configuration (§13). Both live behind the same
 * `user_scoped` RLS policy, so Postgres — not application code — keeps one user's choice out of
 * another's session.
 *
 * Default is false, and a missing row reads as false. That matters because plugin registration is
 * boot-time and deployment-wide, while this setting is per user and live-read: the tools are
 * always registered, and each write handler asks this module whether *this* caller opted in.
 *
 * `readGithubWriteEnabled` is the plugin-facing read path. It takes an already user-scoped
 * DbSession (the tool handler's ctx.db) so a tool never opens a second transaction mid-turn;
 * the store's get/set methods are for HTTP handlers, which have a userId but no session.
 *
 * @api-declaration
 * UserGithubSettings — { writeEnabled, updatedAt }
 * UserGithubSettingsStore — get(userId), setWriteEnabled(userId, enabled)
 * createUserGithubSettingsStore(db) -> UserGithubSettingsStore
 * readGithubWriteEnabled(session) -> Promise<boolean> — false when no row exists
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from './postgres.js';

export interface UserGithubSettings {
  writeEnabled: boolean;
  updatedAt: string | null;
}

export interface UserGithubSettingsStore {
  get(userId: string): Promise<UserGithubSettings>;
  setWriteEnabled(userId: string, enabled: boolean): Promise<UserGithubSettings>;
}

interface SettingsRow {
  write_enabled: boolean;
  updated_at: string;
}

/** Read through a session a caller already scoped (a plugin tool's ctx.db). A user who has never
 *  touched the switch has no row, which is a deliberate "no". */
export async function readGithubWriteEnabled(session: DbSession): Promise<boolean> {
  const rows = await session.query<{ write_enabled: boolean }>(
    'select write_enabled from user_github_settings',
  );
  return rows[0]?.write_enabled ?? false;
}

export function createUserGithubSettingsStore(db: PostgresClient): UserGithubSettingsStore {
  return {
    async get(userId: string): Promise<UserGithubSettings> {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<SettingsRow>(
          'select write_enabled, updated_at from user_github_settings where user_id = $1',
          [userId],
        ),
      );
      const row = rows[0];
      return {
        writeEnabled: row?.write_enabled ?? false,
        updatedAt: row?.updated_at ?? null,
      };
    },

    async setWriteEnabled(userId: string, enabled: boolean): Promise<UserGithubSettings> {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<SettingsRow>(
          `insert into user_github_settings (user_id, write_enabled, updated_at) values ($1, $2, now())
           on conflict (user_id) do update set write_enabled = excluded.write_enabled, updated_at = now()
           returning write_enabled, updated_at`,
          [userId, enabled],
        ),
      );
      return {
        writeEnabled: rows[0].write_enabled,
        updatedAt: rows[0].updated_at,
      };
    },
  };
}
