/**
 * @file orchestrator/src/orchestrator/keyRegistry.ts
 * @stamp 2026-11-12
 * @architectural-role IO Wrapper — registers a plugin's setting/credential names and their consumers
 * @description
 * Two facts are written here, and they answer two different questions.
 *
 * **The registry row** (`setting_keys`, `credential_names`, `user_credential_names`,
 * `user_integration_setting_keys`, from db/migrations/0113) answers "is this name real?". The FKs on
 * the value tables reject a misspelled name at write time, which is the property the old CHECK
 * constraints bought and the reason this registry exists at all. A plugin declares its names on
 * `info` and the FK accepts them from then on, with no core migration.
 *
 * **The consumer row** (`key_consumers`, from 0125) answers "who still uses it?". The registry's
 * `owner` column could never answer that: it is one column for a many-to-many fact, and it cannot be
 * widened because `provider_credentials.name` has a foreign key onto `credential_names(name)` and a
 * FK needs its referenced columns unique on their own. So consumers live in their own table with no
 * FK, and the purge reads that table to decide whether a value may be deleted
 * (docs/extensions.md §3).
 *
 * Both are written from one declaration, which is what stops them drifting: a package that declares
 * `hardcover_api_key` gets a registry row and a consumer row in the same transaction.
 *
 * **`owner` is claimable only while nothing else consumes the name.** Registration inserts with `on
 * conflict do nothing`, so a first claimant keeps the slot by default — which is why `notion_token`
 * still said `lists` long after Notion owned it. `reconcileRegistryOwners` runs once after every
 * package has loaded and points each `owner` at a package that actually consumes the name. Doing it
 * in one pass rather than inside each insert makes the result independent of load order, which is
 * alphabetical and has nothing to do with who reads what. `owner` remains display-only:
 * `key_consumers` is the authority.
 *
 * Failure here is logged, never fatal: the same rule the loader applies to a broken plugin
 * (principles.md §11 — observable failure, not fatal). A plugin whose names fail to register
 * will fail its own first write with an FK violation, which names the missing key, so the failure is
 * still specific and lands where the plugin is used rather than at boot.
 *
 * @api-declaration
 * registerPluginKeys(db, pluginId, names) — reconcile registry + consumer rows; returns how many
 *   names were attempted
 * registerCoreKeyConsumers(db) — record the names core itself reads, once per boot
 * reconcileRegistryOwners(db) — point each registry row's `owner` at a package that consumes it
 * consumersOf(db, kind, name) — every package that consumes a name
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';

/** The four kinds a package may declare, matching `key_consumers.kind` and `plugin_assets.kind`. */
export type KeyKind = 'setting' | 'credential' | 'user_credential' | 'user_integration_setting';

/** A name this package reads but does not introduce — declared so a purge elsewhere cannot take it
 *  away. `notifications` owns `ntfy_topic`; `temporal` and `seqta` consume it. */
export interface KeyConsumer {
  kind: KeyKind;
  name: string;
}

export interface PluginKeyNames {
  settingKeys?: readonly string[];
  credentialNames?: readonly string[];
  userCredentialNames?: readonly string[];
  userIntegrationSettingKeys?: readonly string[];
  /** Names declared by *another* package that this one resolves. A read that is not listed here is
   *  invisible to the purge, so purging the declaring package would remove a value this one still
   *  needs. `verify-plugin-config.mjs` checks this against the code. */
  consumes?: readonly KeyConsumer[];
}

/** The four registry tables, with the column each keys on and the consumer kind it corresponds to. */
const REGISTRIES = [
  ['setting_keys', 'key', 'settingKeys', 'setting'],
  ['credential_names', 'name', 'credentialNames', 'credential'],
  ['user_credential_names', 'name', 'userCredentialNames', 'user_credential'],
  ['user_integration_setting_keys', 'key', 'userIntegrationSettingKeys', 'user_integration_setting'],
] as const;

/** Names are SQL identifiers by construction: lowercase, digits, underscores. The loader rejects a
 *  plugin id that isn't, and these follow the same shape. Validated here too so a typo in a plugin's
 *  own list fails loudly ("that name is not a setting key") rather than reaching the FK. */
const NAME_PATTERN = /^[a-z0-9_]+$/;

/** What the platform itself reads from names that packages declare. Registered once per boot by
 *  `registerCoreKeyConsumers`.
 *
 *  Scope rule, so this list does not grow into a copy of every constant: a row belongs here only
 *  when **a package declares the name and core reads it**. Those are the names a package's purge
 *  could take away from the platform. A core-owned name (`workspace_timezone`, the LLM api keys) is
 *  never declared by a package, so no package purge can reach it and there is nothing to protect.
 *
 *  The two that matter most are the Google OAuth pair: `plugins/calendar` declares them because its
 *  settings form is where a person enters them, while `io/userIntegrations.ts` builds the client that
 *  every member's Gmail grant (the Email package) and Calendar grant uses. Without these rows, purging
 *  `calendar` would delete the app credential and stop all mail sync.
 *
 *  `ntfy_server_url` and `notifications_enabled` are here for the same reason from the other
 *  direction: `plugins/notifications` declares them, and core's `io/notificationSender.ts` (alarms,
 *  routines, SEQTA digests) resolves them. The `ntfy_topic` case is different — core never reads it;
 *  `temporal` and `seqta` do, and they declare it themselves under `consumes`. */
const CORE_CONSUMERS: readonly KeyConsumer[] = [
  // calendar declares these; core resolves them for every member's Google grant and for the
  // deployment settings forms in server/adminSettingsIo.ts.
  { kind: 'setting', name: 'google_calendar_client_id' },
  { kind: 'setting', name: 'google_calendar_owner_user_id' },
  { kind: 'setting', name: 'calendar_owner_user_id' },
  { kind: 'setting', name: 'mask_work_calendar' },
  { kind: 'credential', name: 'google_calendar_client_secret' },
  // calendar declares the per-member Google config; core's resolver and /v1/me/integrations read it.
  { kind: 'user_credential', name: 'google_gmail_refresh_token' },
  { kind: 'user_credential', name: 'google_calendar_refresh_token' },
  // google-drive declares the tools; core's resolver performs the OAuth grant and /v1/me/integrations
  // reports it, the same split as the two Google grants above.
  { kind: 'user_credential', name: 'google_drive_refresh_token' },
  { kind: 'user_integration_setting', name: 'google_calendar_id' },
  { kind: 'user_integration_setting', name: 'google_calendar_sync_token' },
  // email and notion declare a member secret; core's /v1/me/integrations reports and deletes it.
  { kind: 'user_credential', name: 'notion_token' },
  { kind: 'user_integration_setting', name: 'notion_lists_data_source_id' },
  // github declares its own token; core's GitHub routes store, read and revoke it.
  { kind: 'user_credential', name: 'github_token' },
  // notifications declares these; core's alarm and routine notifier resolves them.
  { kind: 'setting', name: 'ntfy_server_url' },
  { kind: 'setting', name: 'notifications_enabled' },
  // recipes declares this; the deployment settings form in core reads and writes it.
  { kind: 'setting', name: 'default_recipe_servings' },
  // web declares these; core's grounding and LLM-connection resolvers use them.
  { kind: 'credential', name: 'gemini_api_key' },
  { kind: 'credential', name: 'exa_api_key' },
];

export async function registerPluginKeys(
  db: PostgresClient,
  pluginId: string,
  names: PluginKeyNames,
): Promise<number> {
  let registered = 0;

  // The declaration flattened into (kind, name) pairs, so the consumer write and the registry write
  // are derived from one list rather than two that could disagree.
  const owns: Array<{ kind: KeyKind; name: string }> = [];
  for (const [, , field, kind] of REGISTRIES) {
    const declared = names[field];
    if (!declared || declared.length === 0) continue;
    for (const name of declared) {
      if (NAME_PATTERN.test(name)) {
        owns.push({ kind, name });
      } else {
        log.warn(`plugin "${pluginId}" declared an invalid ${field} entry "${name}" — skipped (must match ${NAME_PATTERN})`);
      }
    }
  }

  const consumes = (names.consumes ?? []).filter((entry) => {
    if (!NAME_PATTERN.test(entry.name)) {
      log.warn(`plugin "${pluginId}" declared an invalid consumes entry "${entry.name}" — skipped`);
      return false;
    }
    return true;
  });

  // Called even when the list is empty, deliberately: a package that has *stopped* declaring a name
  // must lose its consumer row, or the value it used to read stays alive forever and a purge never
  // cleans it up. "Declares nothing" means "consumes nothing", which is exactly what this writes.
  await reconcileConsumers(db, pluginId, [...owns, ...consumes]);

  for (const [table, column, field, kind] of REGISTRIES) {
    const valid = owns.filter((entry) => entry.kind === kind).map((entry) => entry.name);
    if (valid.length === 0) continue;

    // One statement per registry, not per name: a plugin with ten settings costs one round trip.
    // `do nothing` rather than `do update` on conflict: an already-registered name keeps its owner
    // here, and `reconcileRegistryOwners` corrects a stale one once every package has loaded. The
    // two-step is deliberate — deciding an owner inside the insert would make the result depend on
    // package load order, which is alphabetical and has nothing to do with who reads what.
    const placeholders = valid.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(', ');
    const params = valid.flatMap((name) => [name, pluginId]);

    try {
      await db.withSystemScope((session) =>
        session.query(
          `insert into ${table} (${column}, owner) values ${placeholders} on conflict (${column}) do nothing`,
          params,
        ),
      );
      registered += valid.length;
    } catch (err) {
      // A missing registry table means migration 0113 has not been applied yet. Say that plainly —
      // it is the one failure with an obvious fix, and burying it in a generic error wastes the
      // operator's time.
      log.error(
        `plugin "${pluginId}" could not register its ${field} — has db/migrations/0113_key_registry.sql been applied? ` +
          `(run: db/migrate.sh apply)`,
        err,
      );
    }
  }

  return registered;
}

/**
 * Point every registry row's `owner` at a package that actually consumes it.
 *
 * This exists because `owner` is display and `key_consumers` is authority, and the two drift the
 * moment a package stops declaring a name or is removed: `notion_token` said `lists` for months after
 * Notion took over, because `on conflict do nothing` preserved the first claimant forever. Correcting
 * it here rather than inside each insert makes the result independent of package load order — every
 * package has registered by the time this runs.
 *
 * A name nobody consumes is left alone. That happens only when a package's directory was deleted
 * without a purge, and silently reassigning it would hide the fact; the value is still there and a
 * purge will still find it through `plugin_assets`.
 *
 * Idempotent. Never deletes a registry row: rows are load-bearing for the foreign keys.
 */
export async function reconcileRegistryOwners(db: PostgresClient): Promise<number> {
  const REGISTRY_PAIRS: ReadonlyArray<[table: string, column: string, kind: KeyKind]> = [
    ['setting_keys', 'key', 'setting'],
    ['credential_names', 'name', 'credential'],
    ['user_credential_names', 'name', 'user_credential'],
    ['user_integration_setting_keys', 'key', 'user_integration_setting'],
  ];

  let corrected = 0;
  try {
    await db.withSystemScope(async (session) => {
      for (const [table, column, kind] of REGISTRY_PAIRS) {
        // A survivor that is not core is preferred: `owner` answers "which package introduced this",
        // and `core` is not a package. Where core is the only consumer the current owner is left
        // alone rather than being rewritten to a non-answer.
        const updated = await session.query(
          `update ${table} r
              set owner = s.plugin_id
             from (
               select c.name, min(c.plugin_id) filter (where c.plugin_id <> 'core') as plugin_id
                 from key_consumers c
                where c.kind = $1
                group by c.name
             ) s
            where r.${column} = s.name
              and s.plugin_id is not null
              and s.plugin_id <> r.owner
              and not exists (
                select 1 from key_consumers own
                 where own.kind = $1 and own.name = r.${column} and own.plugin_id = r.owner
              )
            returning r.${column}`,
          [kind],
        );
        corrected += updated.length;
      }
    });
  } catch (err) {
    // Older database without 0125, or a transient failure. Display-only: a wrong owner label must
    // never stop the platform booting.
    log.warn('could not reconcile registry owners against key_consumers (has 0125_key_consumers.sql been applied?)', err);
  }
  return corrected;
}

/**
 * Reconcile this package's consumer rows: drop the claims it no longer makes, keep the ones it does.
 *
 * Reconciliation rather than append is what makes a dropped declaration stop counting, exactly as
 * `assetRegistry.ts` does for purge assets. It also means a package cannot accumulate claims about
 * names it stopped reading, which would keep a value alive forever.
 */
async function reconcileConsumers(
  db: PostgresClient,
  pluginId: string,
  consumers: readonly { kind: KeyKind; name: string }[],
): Promise<void> {
  const keep = consumers.map((entry) => `${entry.kind}:${entry.name}`);

  try {
    await db.withSystemScope(async (session) => {
      await session.query(
        `delete from key_consumers
          where plugin_id = $1
            and (kind || ':' || name) <> all ($2::text[])`,
        [pluginId, keep],
      );

      // A package that declares nothing (most of them) has already been reconciled by the delete
      // above: its old rows are gone. There is nothing to insert, and an empty VALUES list is a
      // syntax error rather than a no-op.
      if (consumers.length === 0) return;

      // ($2, $3, $1), ($4, $5, $1), … — one pair per entry, all sharing the package id.
      const placeholders = consumers.map((_, i) => `($${i * 2 + 2}, $${i * 2 + 3}, $1)`).join(', ');
      const params: unknown[] = [pluginId];
      for (const entry of consumers) params.push(entry.kind, entry.name);

      await session.query(
        `insert into key_consumers (kind, name, plugin_id) values ${placeholders}
         on conflict (kind, name, plugin_id) do nothing`,
        params,
      );
    });
  } catch (err) {
    log.error(
      `plugin "${pluginId}" could not register its key consumers — has db/migrations/0125_key_consumers.sql been applied? ` +
        `A purge would then not know this package needs its values.`,
      err,
    );
  }
}

/**
 * Record the names core itself reads. Called once per boot, after the plugin pass, because the
 * consumer rows only make sense alongside the packages that declare them.
 *
 * Idempotent: the insert is `on conflict do nothing`, and nothing is ever deleted here. Core's list
 * is a constant in this file rather than a declaration, because core is not a package and has no
 * manifest to declare it on.
 */
export async function registerCoreKeyConsumers(db: PostgresClient): Promise<number> {
  try {
    const placeholders = CORE_CONSUMERS.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2}, 'core')`).join(', ');
    const params = CORE_CONSUMERS.flatMap((entry) => [entry.kind, entry.name]);
    await db.withSystemScope((session) =>
      session.query(
        `insert into key_consumers (kind, name, plugin_id) values ${placeholders}
         on conflict (kind, name, plugin_id) do nothing`,
        params,
      ),
    );
    return CORE_CONSUMERS.length;
  } catch (err) {
    log.error(
      'core could not register its key consumers — has db/migrations/0125_key_consumers.sql been applied?',
      err,
    );
    return 0;
  }
}

/** Every package that currently consumes a name. Read by the purge and by the credentials list, which
 *  is why it lives here rather than inside purge.ts: both need the same answer to "who uses this?". */
export async function consumersOf(db: PostgresClient, kind: KeyKind, name: string): Promise<string[]> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ plugin_id: string }>(
      'select plugin_id from key_consumers where kind = $1 and name = $2 order by plugin_id',
      [kind, name],
    ),
  );
  return rows.map((row) => row.plugin_id);
}
