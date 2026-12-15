/**
 * @file orchestrator/src/io/providerCredentials.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — encrypted, DB-backed secret storage
 * @description
 * Backs the credentials named below (db/migrations/0008_provider_credentials.sql,
 * 0014_calendar_ics_credentials.sql, 0016_web_search_credentials.sql,
 * 0018_google_calendar_oauth.sql, 0034_notifications_credentials_settings.sql,
 * 0065_opendesign_credential.sql, and each later widen — most recently
 * 0103_gemini_research_credential.sql) with
 * createFieldCipher (io/fieldCipher.ts) — reused as-is, no
 * crypto reimplemented here. resolve() is this codebase's first decrypt-on-read call site;
 * fieldCipher.ts's own preamble notes none existed yet, only the encrypt-on-write idiom in
 * ingestNoteTool.ts.
 *
 * The one shape every secret in this codebase uses (docs/principles.md §12): a closed, named
 * vocabulary, encrypted at rest, never returned in plaintext or ciphertext once set — a new secret
 * is a new name added to CREDENTIAL_NAMES plus a migration widening the CHECK constraint, not a
 * new parallel mechanism. Non-secret config that merely selects or configures behavior (a user id,
 * a feature flag) never belongs in this vocabulary — see DIBBLER_NOTION_OWNER_USER_ID and
 * DIBBLER_CALENDAR_OWNER_USER_ID, both deliberately plain env instead.
 *
 * resolve()'s env-fallback-and-seed behavior is what lets this ship against an existing,
 * non-empty deployment without a manual DB write on cutover day: if no row exists yet, it uses
 * the caller-supplied legacy env value for *this* boot and persists it, so every boot after the
 * first reads only from the DB. UNMANAGED_SENTINEL lets an operator later replace a scrubbed env
 * var with an explicit "this is not a real fallback" marker, so a since-deleted DB row fails
 * closed (principles.md §6) instead of silently booting on stale placeholder text — index.ts
 * is where that fail-closed check actually happens, for the LLM keys; this module just refuses
 * to treat the sentinel as a usable fallback.
 *
 * No RLS applies to provider_credentials (it has no user_id — see the migration), so this reads
 * PostgresClient.withSystemScope, never withUserScope.
 *
 * @api-declaration
 * CREDENTIAL_NAMES — the fixed vocabulary (mirrors 0008's CHECK constraint)
 * UNMANAGED_SENTINEL — env value treated as "no fallback available" post-cutover
 * createProviderCredentialStore(db, cipher) -> ProviderCredentialStore
 *   .list() -> Promise<CredentialSummary[]> — always all CREDENTIAL_NAMES; never plaintext/ciphertext
 *   .resolve(name, envFallback) -> Promise<string | undefined> — DB value if a row exists; else
 *     seeds+returns envFallback if it's set and isn't UNMANAGED_SENTINEL; else undefined
 *   .set(name, plaintext) -> Promise<void> — encrypt + upsert; the only admin-route write path
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withSystemScope, AES via cipher)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { FieldCipher } from './fieldCipher.js';
import type { PostgresClient } from './postgres.js';

export const CREDENTIAL_NAMES = [
  'deepseek_api_key',
  'openrouter_api_key',
  'opendesign_api_key',
  'opencode_go_api_key',
  'voyage_api_key',
  'openai_api_key',
  'cozi_ics_url',
  'outlook_ics_url',
  'brave_api_key',
  'tavily_api_key',
  'gemini_api_key',
  'exa_api_key',
  'hardcover_api_key',
  'google_calendar_client_secret',
  'ntfy_topic',
  'irc_server_password',
  'cloudflare_access_api_token',
] as const;
export type CredentialName = (typeof CREDENTIAL_NAMES)[number];

/** A credential name a plugin owns, declared on its `info.credentialNames` and registered at load
 *  (keyRegistry.ts, db/migrations/0113). Same shape as AnySettingName: keeps the core vocabulary's
 *  autocomplete while a plugin may pass a name it registered itself. */
export type AnyCredentialName = CredentialName | (string & {});

export const UNMANAGED_SENTINEL = 'unused-managed-in-db';

export interface CredentialSummary {
  /** Any registered name, not just the core vocabulary: a package's own credential is listed the
   *  same way (db/migrations/0113 + 0125, docs/extensions.md §1). */
  name: string;
  configured: boolean;
  updatedAt: string | null;
  /** Non-secret description of what the value points at, when a caller recorded one. */
  label: string | null;
  /** Every package that declares or reads this name, plus `core` when the platform itself reads it.
   *  This is the column that answers "who needs this?", and it is the same table the purge consults,
   *  so the list cannot disagree with what a purge would do. */
  usedBy: string[];
}

export interface ProviderCredentialStore {
  list(): Promise<CredentialSummary[]>;
  resolve(name: AnyCredentialName, envFallback: string | undefined): Promise<string | undefined>;
  set(name: AnyCredentialName, plaintext: string, label?: string): Promise<void>;
  /** True when this name is a shared credential an installed package declares. The route layer
   *  refuses a write to anything else, so no value can be stored that no package reads. Derived from
   *  the same registry + consumer rows `list()` reads, rather than from the TypeScript constant —
   *  which is what made a third-party package's credential invisible and unsettable. */
  isWritable(name: string): Promise<boolean>;
  /** Remove a stored value. Structural counterpart to set(): this store is write-only by design
   *  (principles.md §12), so deleting a value removes the capability without ever revealing it.
   *  Used by the plugin purge path (docs/modularity.md §11), admin-only at the route layer. */
  delete(name: AnyCredentialName): Promise<boolean>;
}

export function createProviderCredentialStore(db: PostgresClient, cipher: FieldCipher): ProviderCredentialStore {
  async function set(name: AnyCredentialName, plaintext: string, label?: string): Promise<void> {
    await db.withSystemScope((session) =>
      session.query(
        `insert into provider_credentials (name, ciphertext, label, updated_at) values ($1, $2, $3, now())
         on conflict (name) do update set ciphertext = excluded.ciphertext,
                                         label = coalesce(excluded.label, provider_credentials.label),
                                         updated_at = now()`,
        [name, cipher.encrypt(plaintext), label ?? null],
      ),
    );
  }

  return {
    async list(): Promise<CredentialSummary[]> {
      // Registry-driven, not constant-driven: every row in `credential_names` is listed, whatever
      // package registered it. That is the "nothing declared may be invisible" half of the rule
      // (docs/extensions.md §1) — the constant this replaced could only ever show our own names.
      //
      // `usedBy` is what makes the list useful: it names every package that declares or reads the
      // name, so "who needs this?" is answerable without opening six Extensions entries. An empty
      // list means the declaring package's directory was deleted without a purge; the value is still
      // shown so it can be found and removed, and `isWritable` refuses to set a new one.
      const rows = await db.withSystemScope((session) =>
        session.query<{
          name: string;
          updated_at: string | null;
          label: string | null;
          used_by: string[] | null;
        }>(
          `select r.name,
                  pc.updated_at,
                  pc.label,
                  array_agg(c.plugin_id order by c.plugin_id)
                    filter (where c.plugin_id is not null) as used_by
             from credential_names r
             left join provider_credentials pc on pc.name = r.name
             left join key_consumers c on c.kind = 'credential' and c.name = r.name
            group by r.name, pc.updated_at, pc.label
            order by r.name`,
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

    async isWritable(name) {
      const rows = await db.withSystemScope((session) =>
        session.query<{ writable: boolean }>(
          `select exists (
                    select 1 from credential_names r
                     where r.name = $1
                       and (r.owner = 'core'
                            or exists (select 1 from key_consumers c
                                        where c.kind = 'credential' and c.name = r.name))
                  ) as writable`,
          [name],
        ),
      );
      return rows[0]?.writable === true;
    },

    async resolve(name, envFallback) {
      const rows = await db.withSystemScope((session) =>
        session.query<{ ciphertext: string }>('select ciphertext from provider_credentials where name = $1', [name]),
      );
      if (rows[0]) return cipher.decrypt(rows[0].ciphertext);
      if (!envFallback || envFallback === UNMANAGED_SENTINEL) return undefined;
      await set(name, envFallback);
      return envFallback;
    },

    set,

    async delete(name) {
      // Returns whether a row existed, so a purge can report "removed" rather than "attempted".
      const rows = await db.withSystemScope((session) =>
        session.query<{ name: string }>(
          'delete from provider_credentials where name = $1 returning name',
          [name],
        ),
      );
      return rows.length > 0;
    },
  };
}
