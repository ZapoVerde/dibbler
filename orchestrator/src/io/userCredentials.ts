/**
 * @file orchestrator/src/io/userCredentials.ts
 * @stamp 2026-10-31
 * @architectural-role IO Wrapper — encrypted, per-user secret storage
 * @description
 * The per-user sibling to io/providerCredentials.ts (db/migrations/0074_user_credentials.sql).
 * provider_credentials is deliberately deployment-wide and RLS-exempt: an LLM key, a Notion token,
 * or a Brave Search key belongs to the deployment, and sharing it is the intent. A GitHub personal
 * access token is different — it grants access to one person's repositories, so a single shared
 * row would let user A's token act as user B (docs/principles.md §4). This table carries
 * user_id and the standard `user_scoped` RLS policy, so Postgres enforces the boundary even if a
 * caller passes the wrong id.
 *
 * Same shape as the deployment store otherwise: a closed CREDENTIAL_NAMES vocabulary (mirrored by
 * the migration's CHECK constraint), encrypted at rest via createFieldCipher, and write-only from
 * the API surface — list() reports only "configured" plus `updated_at`.
 *
 * Two call styles, matching two real call sites:
 *  - createUserCredentialStore(db, cipher) opens its own withUserScope transaction for HTTP
 *    handlers, which receive a userId but no session.
 *  - readUserCredential(session, name, cipher) reads through a session a caller already has
 *    (a tool handler's ctx.db, which invokeTool already scoped). Plugins use this so they never
 *    open a second connection mid-transaction.
 *
 * No env fallback exists here, by design: a per-user secret has no deployment-wide environment
 * variable that could stand in for it, and silently attributing one person's token to everyone
 * would defeat the reason this table exists.
 *
 * @api-declaration
 * USER_CREDENTIAL_NAMES — the fixed per-user vocabulary (mirrors 0074's CHECK constraint)
 * UserCredentialSummary — { name, configured, updatedAt }, never plaintext/ciphertext
 * createUserCredentialStore(db, cipher) -> UserCredentialStore
 *   .list(userId) -> Promise<UserCredentialSummary[]> — every known name, configured or not
 *   .resolve(userId, name) -> Promise<string | undefined> — decrypted value, or undefined
 *   .set(userId, name, plaintext, label?) -> Promise<void> — encrypt + upsert; label is non-secret
 *     display text (e.g. the GitHub login), never the token itself
 *   .delete(userId, name) -> Promise<void> — disconnect (no-op when absent)
 * readUserCredential(session, name, cipher) -> Promise<string | undefined> — read through an
 *   already user-scoped DbSession
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, AES via cipher)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { FieldCipher } from './fieldCipher.js';
import type { DbSession, PostgresClient } from './postgres.js';

export const USER_CREDENTIAL_NAMES = [
  'github_token',
  // 0099: the three integration grants moved off the deployment store. Each is a per-person
  // credential now — see db/migrations/0099_user_integrations.sql.
  'google_gmail_refresh_token',
  'google_calendar_refresh_token',
  // google-drive: the same per-member Google grant shape as the two above, for the Drive add-on.
  'google_drive_refresh_token',
  'notion_token',
] as const;
export type UserCredentialName = (typeof USER_CREDENTIAL_NAMES)[number];

/** A per-member secret name a plugin owns, declared on its `config` and registered at load
 *  (docs/extensions.md §2). Same shape as `AnyCredentialName`: the closed vocabulary keeps its
 *  autocomplete while a plugin may pass a name it registered itself. */
export type AnyUserCredentialName = UserCredentialName | (string & {});

export interface UserCredentialSummary {
  /** Any registered name, not just the core vocabulary: a package's own per-member credential is
   *  listed the same way (db/migrations/0113 + 0125). */
  name: string;
  configured: boolean;
  updatedAt: string | null;
  /** Non-secret display label (the GitHub login, for example), or null when never recorded. */
  label: string | null;
  /** Every package that declares or reads this name. Never an empty list for a listed row: a name
   *  nothing consumes is not listed. Deliberately no count of how many members have set it —
   *  `user_credentials` is RLS-forced and the app role has no system-scoped policy, so an
   *  all-members read returns zero rows. Recorded as a deviation in docs/extensions.md §1. */
  usedBy: string[];
}

export interface UserCredentialStore {
  list(userId: string): Promise<UserCredentialSummary[]>;
  resolve(userId: string, name: AnyUserCredentialName): Promise<string | undefined>;
  /** Like resolve(), plus the row's updated_at. Per-user clients cache their access token, so the
   *  resolver needs a cheap way to notice that the refresh token was replaced and rebuild. */
  resolveWithMeta(
    userId: string,
    name: AnyUserCredentialName,
  ): Promise<{ value: string; updatedAt: string } | undefined>;
  /** Every member with a row for this credential name, for the background loops that now run per
   *  connected member instead of once per household. Reads `users` (not RLS-scoped) and probes each
   *  row through that member's own scope, so it never needs a privileged read of ciphertext. */
  listUsersWith(name: AnyUserCredentialName): Promise<string[]>;
  set(userId: string, name: AnyUserCredentialName, plaintext: string, label?: string): Promise<void>;
  delete(userId: string, name: AnyUserCredentialName): Promise<void>;
}

export async function readUserCredential(
  session: DbSession,
  name: UserCredentialName,
  cipher: FieldCipher,
): Promise<string | undefined> {
  const rows = await session.query<{ ciphertext: string }>(
    'select ciphertext from user_credentials where name = $1',
    [name],
  );
  return rows[0] ? cipher.decrypt(rows[0].ciphertext) : undefined;
}

export function createUserCredentialStore(db: PostgresClient, cipher: FieldCipher): UserCredentialStore {
  async function set(userId: string, name: UserCredentialName, plaintext: string, label?: string): Promise<void> {
    await db.withUserScope(userId, (session) =>
      session.query(
        `insert into user_credentials (user_id, name, ciphertext, label, updated_at) values ($1, $2, $3, $4, now())
         on conflict (user_id, name) do update set ciphertext = excluded.ciphertext, label = excluded.label, updated_at = now()`,
        [userId, name, cipher.encrypt(plaintext), label ?? null],
      ),
    );
  }

  async function resolveWithMeta(
    userId: string,
    name: UserCredentialName,
  ): Promise<{ value: string; updatedAt: string } | undefined> {
    const rows = await db.withUserScope(userId, (session) =>
      session.query<{ ciphertext: string; updated_at: string }>(
        'select ciphertext, updated_at from user_credentials where user_id = $1 and name = $2',
        [userId, name],
      ),
    );
    const row = rows[0];
    return row ? { value: cipher.decrypt(row.ciphertext), updatedAt: row.updated_at } : undefined;
  }

  return {
    async list(userId: string): Promise<UserCredentialSummary[]> {
      // Registry-driven, like the deployment store (docs/extensions.md §1): every row in
      // `user_credential_names` is listed, whatever package registered it, so a third-party
      // package's per-member credential appears without a core constant edit. The join is the
      // caller's own rows, because `user_credentials` is RLS-forced — one member's grant is never
      // listed for another.
      const rows = await db.withUserScope(userId, (session) =>
        session.query<{
          name: string;
          updated_at: string | null;
          label: string | null;
          used_by: string[] | null;
        }>(
          `select r.name,
                  uc.updated_at,
                  uc.label,
                  array_agg(c.plugin_id order by c.plugin_id)
                    filter (where c.plugin_id is not null) as used_by
             from user_credential_names r
             left join user_credentials uc on uc.name = r.name and uc.user_id = $1
             left join key_consumers c on c.kind = 'user_credential' and c.name = r.name
            group by r.name, uc.updated_at, uc.label
            order by r.name`,
          [userId],
        ),
      );
      return rows.map((row) => ({
        name: row.name,
        updatedAt: row.updated_at,
        configured: row.updated_at !== null,
        label: row.label,
        usedBy: row.used_by ?? [],
      }));
    },

    async resolve(userId: string, name: UserCredentialName): Promise<string | undefined> {
      return db.withUserScope(userId, (session) => readUserCredential(session, name, cipher));
    },

    resolveWithMeta,

    async listUsersWith(name: UserCredentialName): Promise<string[]> {
      // `users` is the non-RLS directory; user_credentials is RLS-forced, so each candidate is
      // probed through its own user scope rather than read privileged in one query.
      const rows = await db.withSystemScope((session) =>
        session.query<{ user_id: string }>(
          `select user_id from users
            where user_id <> '00000000-0000-0000-0000-000000000000'
            order by created_at`,
        ),
      );
      const connected: string[] = [];
      for (const row of rows) {
        if (await resolveWithMeta(row.user_id, name)) connected.push(row.user_id);
      }
      return connected;
    },

    set,

    async delete(userId: string, name: UserCredentialName): Promise<void> {
      await db.withUserScope(userId, (session) =>
        session.query('delete from user_credentials where user_id = $1 and name = $2', [userId, name]),
      );
    },
  };
}
