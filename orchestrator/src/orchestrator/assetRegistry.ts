/**
 * @file orchestrator/src/orchestrator/assetRegistry.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — records what a package owns, for the purge path
 * @description
 * `plugin_assets` (db/migrations/0118) is the purge manifest, recorded as data rather than read from
 * the package's own `info` at purge time. The reason is structural: the moment you most want to purge
 * is the moment the package directory is already gone, and its declaration went with it.
 *
 * This module is the writer, the same shape keyRegistry.ts is for setting and credential names, and
 * `loadPlugins` calls it once per package right after `registerPluginKeys`. A package declares:
 *
 *     purge: {
 *       tables: ['irc_downloads', 'irc_connections'],
 *       settings: ['irc_server', 'irc_port'],
 *       credentials: ['irc_server_password'],
 *       userCredentials: ['irc_user_token'],
 *       userIntegrationSettings: ['irc_channel_id'],
 *       files: [{ env: 'DIBBLER_IRC_DIR', subdir: '.' }],
 *     }
 *
 * Everything is optional. A package that declares nothing registers nothing, which the purge reports
 * as "nothing was declared" rather than as success.
 *
 * **Reconciliation, not append.** A re-declared asset set replaces the old one, so removing a table
 * from a package's manifest removes it from the purge list too. Without that, the registry would
 * accumulate claims about assets the package no longer owns — and a purge would try to delete them.
 *
 * Two facts this module cannot know and does not guess:
 *
 *   - `droppable`: whether some other table holds an FK into one of these. That is a property of the
 *     schema, set by the migration that adds the FK, and it survives a re-registration (the writer
 *     only updates the identifier set, never resets droppable to true).
 *   - whether the declared table actually exists. A package may declare a table its migration has not
 *     run yet; the purge handles absence, the registry records the claim.
 *
 * Failure is logged, never fatal — the loader's rule for everything a single broken package could
 * otherwise do to boot (principles.md §11).
 *
 * @api-declaration
 * registerPluginAssets(db, pluginId, purge) — reconcile the declaration; returns the asset count
 * declaredAssets(db, pluginId) — the purge path's read: every asset, with droppable and purge_order
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';

/** The manifest shape. Every list optional; a missing list means the package owns none of that kind. */
export interface PluginPurgeDeclaration {
  tables?: readonly string[];
  settings?: readonly string[];
  credentials?: readonly string[];
  userCredentials?: readonly string[];
  userIntegrationSettings?: readonly string[];
  /** Files are declared by environment variable plus a subdirectory, never by an absolute path: the
   *  same package runs in a container with a fixed layout and in a deploy tree with another. The
   *  purge resolves the env var at run time and refuses anything outside it. */
  files?: ReadonlyArray<{ env: string; subdir?: string }>;
}

export type AssetKind =
  | 'table'
  | 'setting'
  | 'credential'
  | 'user_credential'
  | 'user_integration_setting'
  | 'file';

export interface PluginAsset {
  kind: AssetKind;
  identifier: string;
  droppable: boolean;
  purgeOrder: number;
}

/** Identifiers are table names, setting keys, credential names and `ENV/subdir` for files. Validated
 *  so a typo fails here rather than in a purge that deletes the wrong thing. */
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_./-]+$/;

function flatten(purge: PluginPurgeDeclaration): Array<{ kind: AssetKind; identifier: string }> {
  const out: Array<{ kind: AssetKind; identifier: string }> = [];
  const push = (kind: AssetKind, values: readonly string[] | undefined): void => {
    for (const value of values ?? []) {
      if (!IDENTIFIER_PATTERN.test(value)) {
        log.warn(`plugin purge declaration has an invalid ${kind} identifier "${value}" — skipped`);
        continue;
      }
      out.push({ kind, identifier: value });
    }
  };

  push('table', purge.tables);
  push('setting', purge.settings);
  push('credential', purge.credentials);
  push('user_credential', purge.userCredentials);
  push('user_integration_setting', purge.userIntegrationSettings);
  for (const file of purge.files ?? []) {
    // Encoded as `ENV/subdir` so one text column holds the whole locator: the env var alone would
    // mean "the mount root", which for a shared volume is never what a package owns.
    const subdir = file.subdir ?? '.';
    const identifier = `${file.env}/${subdir}`;
    if (!IDENTIFIER_PATTERN.test(identifier)) {
      log.warn(`plugin purge declaration has an invalid file locator "${identifier}" — skipped`);
      continue;
    }
    out.push({ kind: 'file', identifier });
  }
  return out;
}

export async function registerPluginAssets(
  db: PostgresClient,
  pluginId: string,
  purge: PluginPurgeDeclaration | undefined,
): Promise<number> {
  if (!purge) return 0;

  const assets = flatten(purge);
  if (assets.length === 0) return 0;

  try {
    await db.withSystemScope(async (session) => {
      // Reconciliation: drop claims this declaration no longer makes, keep `droppable` for the ones
      // it still does. `droppable` is intentionally absent from the insert column list — the
      // default true applies to a new row, and an existing row keeps whatever the FK-adding migration
      // set it to (the conflict branch below does not touch it).
      const keep = assets.map((asset) => `${asset.kind}:${asset.identifier}`);
      await session.query(
        `delete from plugin_assets
          where plugin_id = $1
            and (kind || ':' || identifier) <> all ($2::text[])`,
        [pluginId, keep],
      );

      const placeholders = assets.map((_, i) => `($1, $${i * 2 + 2}, $${i * 2 + 3})`).join(', ');
      const params: unknown[] = [pluginId];
      for (const asset of assets) params.push(asset.kind, asset.identifier);

      await session.query(
        `insert into plugin_assets (plugin_id, kind, identifier) values ${placeholders}
         on conflict (plugin_id, kind, identifier) do nothing`,
        params,
      );
    });
  } catch (err) {
    // The same rule the key registry follows: a plugin whose assets fail to register still loads.
    // Its purge is then incomplete, which is reported at purge time rather than hidden here.
    log.error(
      `plugin "${pluginId}" could not register its purge assets — has db/migrations/0118_plugin_assets.sql been applied?`,
      err,
    );
    return 0;
  }

  return assets.length;
}

export async function declaredAssets(db: PostgresClient, pluginId: string): Promise<PluginAsset[]> {
  const rows = await db.withSystemScope((session) =>
    session.query<{
      kind: AssetKind;
      identifier: string;
      droppable: boolean;
      purge_order: number;
    }>(
      // `plugin_assets` says what the package claims; `table_ownership` says what is true about the
      // schema (whether something holds an FK into the table, and the order leaves must be deleted in).
      // Where both know a table, the schema's answer wins: a package can rewrite its own manifest, but
      // it cannot argue with a foreign key. The LEFT JOIN keeps a table that is declared but not yet
      // owned (its migration has not run) with the manifest's own defaults.
      `select a.kind, a.identifier,
              coalesce(o.droppable, a.droppable) as droppable,
              coalesce(o.purge_order, a.purge_order) as purge_order
         from plugin_assets a
         left join table_ownership o
                on a.kind = 'table' and o.table_name = a.identifier
        where a.plugin_id = $1
        order by coalesce(o.purge_order, a.purge_order), a.kind, a.identifier`,
      [pluginId],
    ),
  );
  return rows.map((row) => ({
    kind: row.kind,
    identifier: row.identifier,
    droppable: row.droppable,
    purgeOrder: row.purge_order,
  }));
}
