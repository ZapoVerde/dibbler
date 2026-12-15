/**
 * @file orchestrator/src/orchestrator/purge.ts
 * @stamp 2026-11-11
 * @architectural-role Orchestrator — the ordered purge of one package's data
 * @description
 * Purging is the only destructive half of the package lifecycle (docs/modularity.md §11). It runs in
 * a fixed order, because the order is the safety:
 *
 *   0. refuse if an object outside the package depends on one of its tables
 *   1. delete data rows, child before parent, following plugin_assets.purge_order
 *   2. delete credentials, setting values and per-member values
 *   3. delete registry rows — fails loudly if 2 skipped anything, thanks to the FKs from 0113
 *   4. drop tables where plugin_assets.droppable is true; empty the rest
 *   5. forget the migration ledger and the recorded data version
 *   6. delete files, inside the declared mount only
 *
 * Steps 0 and 4 are why this is not `drop table ... cascade`. Two live foreign keys point *into*
 * packages and a third crosses into core:
 *
 *   recipes_meals  ← shopping_logs.recipe_id            (add-on → add-on)
 *   goals          ← postmortems.goal_id                (inside one add-on)
 *   irc_downloads  ← book_reading_progress.download_id  (add-on → CORE)
 *
 * and two agent-authored views join a plugin's table:
 *
 *   agent.v_meal_cost  → recipes_meals
 *   agent.v_meal_spend → recipes_meals
 *
 * A cascade there would destroy household-authored work as a side effect of an admin cleanup, and
 * silently. So a dependent object **refuses** the purge and is named in the report. That refusal is
 * the notification: purge is a deploy-time script, so a report naming `agent.v_meal_cost` is more
 * use than a dialog that cannot show the dependency graph.
 *
 * Everything here is reported, never thrown — a partial purge that says exactly what it did and did
 * not do is useful, and one that guesses is not.
 *
 * @api-declaration
 * purgePlugin({ db, pluginId, dryRun }) — the ordered sequence; returns a full report
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres DDL/DML; may delete files)
 *     state_ownership: []
 *     external_io:     [Postgres, the filesystem]
 */

import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';
import { declaredAssets, type PluginAsset } from './assetRegistry.js';
import type { KeyKind } from './keyRegistry.js';

export interface PurgeBlocker {
  identifier: string;
  /** What depends on it, so the report can say "drop this first" rather than "cannot". */
  dependents: string[];
}

export interface PurgeReport {
  pluginId: string;
  dryRun: boolean;
  /** True when the purge refused before doing anything, because a dependent object survives. */
  refused: boolean;
  blockers: PurgeBlocker[];
  tablesDropped: string[];
  tablesEmptied: string[];
  tablesAbsent: string[];
  rowsDeleted: Record<string, number>;
  credentialsDeleted: string[];
  settingsDeleted: string[];
  /** Values kept because another installed package still consumes them. Reported rather than
   *  silently skipped: a purge that leaves a credential behind without saying so is indistinguishable
   *  from one that forgot it. */
  valuesKept: Array<{ kind: KeyKind; name: string; usedBy: string[] }>;
  userValuesDeleted: number;
  registryDeleted: number;
  ledgerForgotten: number;
  versionForgotten: boolean;
  filesDeleted: string[];
  filesKept: string[];
  /** Anything the run could not do, in the package's own words. Never empty without reason. */
  notes: string[];
}

interface DependentRow {
  dependent: string;
  dependent_kind: string;
  table_name: string;
}

/** Objects outside the package that depend on one of its tables: views (agent-authored joins),
 *  foreign keys from other tables, and materialised views. Queried rather than assumed so the
 *  blocker list names the real objects. */
async function findDependents(
  db: PostgresClient,
  tables: readonly string[],
): Promise<DependentRow[]> {
  if (tables.length === 0) return [];
  return db.withSystemScope((session) =>
    session.query<DependentRow>(
      `select distinct
              coalesce(rc.relname, dc.relname) as dependent,
              coalesce(rc.relkind::text, dc.relkind::text) as dependent_kind,
              t.relname as table_name
         from pg_class t
         join pg_namespace tn on tn.oid = t.relnamespace and tn.nspname = 'public'
         join pg_depend d on d.refobjid = t.oid and d.refclassid = 'pg_class'::regclass
         join pg_rewrite r on r.oid = d.objid
        -- a view over the table
         join pg_class dc on dc.oid = r.ev_class and dc.oid <> t.oid
         left join pg_class rc on rc.oid = dc.oid
        where t.relname = any ($1::text[])
        -- Deliberately NOT filtered by schema. A view over the table is a dependent whether it lives
        -- in public (a workspace's own) or in agent (the agent's). An earlier version compared
        -- relnamespace and so silently missed public views — caught by purging a table a public view
        -- read, which failed at DROP time with "other objects depend on it" instead of refusing.
        union
        select con.conrelid::regclass::text as dependent,
               'constraint' as dependent_kind,
               t.relname as table_name
          from pg_constraint con
          join pg_class t on t.oid = con.confrelid
          join pg_namespace tn on tn.oid = t.relnamespace and tn.nspname = 'public'
         where con.contype = 'f'
           and t.relname = any ($1::text[])
           and con.conrelid <> con.confrelid`,
      [tables],
    ),
  );
}

/** A table's row count, or undefined when the table does not exist. */
async function countRows(db: PostgresClient, table: string): Promise<number | undefined> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ present: boolean; total: string }>(
      `select to_regclass($1) is not null as present,
              case when to_regclass($1) is null then '0'::text
                   else (select count(*)::text from ${quoteIdent(table)})
              end as total`,
      [`public.${table}`],
    ),
  );
  const row = rows[0];
  if (!row?.present) return undefined;
  return Number(row.total);
}

/** Table names come from a package's own declaration, but they still go through here: a purge that
 *  interpolates a manifest string into DDL is one typo from dropping the wrong table. */
function quoteIdent(identifier: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(identifier)) {
    throw new Error(`refusing to interpolate unsafe identifier "${identifier}" into SQL`);
  }
  return `"${identifier}"`;
}

/** Resolve a `file` asset identifier (`ENV/subdir`) into an absolute path inside that mount. */function resolveFileAsset(identifier: string): { path: string; env: string } | undefined {
  const [env, ...rest] = identifier.split('/');
  const subdir = rest.join('/') || '.';
  if (!env) return undefined;
  const root = process.env[env];
  if (!root) return undefined;

  const base = resolve(root);
  const target = resolve(join(base, subdir));
  // The declared subdir and the resolved path must still be inside the mount. A `..` in the manifest
  // would otherwise let a package delete a sibling's files.
  if (target !== base && !target.startsWith(`${base}/`)) return undefined;
  return { path: target, env };
}

/** When a value stays because a survivor consumes it, the registry's `owner` may still name the
 *  package being purged (it introduced the name, and the survivor only read it). Pointing `owner` at
 *  a survivor keeps the display honest; if no survivor declared the name (all of them only consume
 *  it) `owner` is left alone, because there is no better claim to record and the column is display
 *  only — `key_consumers` is the authority. */
async function reconcileKeptOwner(
  db: PostgresClient,
  entry: { kind: KeyKind; name: string },
  survivors: readonly string[],
  purged: string,
): Promise<void> {
  const registry: Record<KeyKind, [table: string, column: string]> = {
    setting: ['setting_keys', 'key'],
    credential: ['credential_names', 'name'],
    user_credential: ['user_credential_names', 'name'],
    user_integration_setting: ['user_integration_setting_keys', 'key'],
  };
  // Core first when it survives: a core-owned name that a package happens to declare is still core's,
  // and handing it to a package would say the platform's own key arrived with an add-on.
  const target = survivors.includes('core') ? 'core' : survivors[0];
  if (!target) return;
  const [table, column] = registry[entry.kind];
  try {
    await db.withSystemScope((session) =>
      session.query(
        `update ${quoteIdent(table)} set owner = $2
          where ${quoteIdent(column)} = $1 and owner = $3`,
        [entry.name, target, purged],
      ),
    );
  } catch {
    // Display-only bookkeeping. A failure here must not fail a purge that already did the real work.
  }
}

export async function purgePlugin({
  db,
  pluginId,
  dryRun = false,
}: {
  db: PostgresClient;
  pluginId: string;
  dryRun?: boolean;
}): Promise<PurgeReport> {
  const report: PurgeReport = {
    pluginId,
    dryRun,
    refused: false,
    blockers: [],
    tablesDropped: [],
    tablesEmptied: [],
    tablesAbsent: [],
    rowsDeleted: {},
    credentialsDeleted: [],
    settingsDeleted: [],
    valuesKept: [],
    userValuesDeleted: 0,
    registryDeleted: 0,
    ledgerForgotten: 0,
    versionForgotten: false,
    filesDeleted: [],
    filesKept: [],
    notes: [],
  };

  const assets = await declaredAssets(db, pluginId);
  if (assets.length === 0) {
    report.notes.push(
      `no purge assets are registered for "${pluginId}" — the package declares none, or it was never loaded here. ` +
        'Nothing was removed. A package that owns tables should declare them in info.purge.',
    );
    return report;
  }

  const tableAssets = assets.filter((a) => a.kind === 'table');
  const tables = tableAssets.map((a) => a.identifier);
  const ownTables = new Set(tables);

  // --- 0. refuse on a surviving dependent -----------------------------------------------------
  //
  // Three kinds of dependency, and only the third refuses:
  //   - a table in this same package (meal_plan_entries → recipes_meals): handled by purge_order.
  //   - a dependency the package has already acknowledged by declaring droppable = false
  //     (irc_downloads ← book_reading_progress, a core table that will always be there): the purge
  //     empties the table instead of dropping it, so the FK's `on delete set null` cleans up the
  //     referencing rows. Reported, not refused.
  //   - anything else — an agent-authored view, another package's table: refused, because removing it
  //     would destroy work outside this package and silently.
  const dependents = await findDependents(db, tables);
  const tolerated = new Map<string, string[]>();
  const byTable = new Map<string, string[]>();

  for (const row of dependents) {
    const label = row.dependent_kind === 'constraint' ? `${row.dependent} (foreign key)` : row.dependent;
    if (ownTables.has(row.dependent)) continue;

    const asset = tableAssets.find((a) => a.identifier === row.table_name);
    if (asset && asset.droppable === false) {
      const list = tolerated.get(row.table_name) ?? [];
      if (!list.includes(label)) list.push(label);
      tolerated.set(row.table_name, list);
      continue;
    }

    const list = byTable.get(row.table_name) ?? [];
    if (!list.includes(label)) list.push(label);
    byTable.set(row.table_name, list);
  }

  if (byTable.size > 0) {
    report.refused = true;
    report.blockers = [...byTable].map(([identifier, list]) => ({ identifier, dependents: list }));
    report.notes.push(
      'purge refused before changing anything: an object outside this package depends on a table it owns. ' +
        'Remove the dependent first (for an agent-authored view, that is the deployment’s own call via run_sql), ' +
        'then re-run. If the dependency is permanent and expected, declare the table droppable: false so the ' +
        'purge empties it instead of dropping it.',
    );
    for (const blocker of report.blockers) {
      log.warn(`purge "${pluginId}": ${blocker.identifier} is depended on by ${blocker.dependents.join(', ')}`);
    }
    return report;
  }

  for (const [table, list] of tolerated) {
    report.notes.push(
      `${table} will be emptied rather than dropped: ${list.join(', ')} depends on it, and emptying lets ` +
        "that foreign key's on-delete rule clean the referencing rows.",
    );
  }

  // --- 1. data rows, leaves first --------------------------------------------------------------
  const ordered = [...tableAssets].sort(
    (a, b) => a.purgeOrder - b.purgeOrder || a.identifier.localeCompare(b.identifier),
  );

  for (const asset of ordered) {
    const count = await countRows(db, asset.identifier);
    if (count === undefined) {
      report.tablesAbsent.push(asset.identifier);
      continue;
    }
    report.rowsDeleted[asset.identifier] = count;
    if (dryRun) continue;
    await db.withSystemScope((session) =>
      session.query(`delete from ${quoteIdent(asset.identifier)}`),
    );
  }

  // --- 2. credentials, settings, per-member values ---------------------------------------------
  //
  // A value is deleted only when this package was its last consumer. `key_consumers` (0125) holds a
  // row per (kind, name, package), so the sequence per declared name is:
  //
  //   release this package's consumer row  →  who else consumes it?
  //     nobody  → delete the value, then the registry row
  //     someone → keep both, and report it
  //
  // This is what makes "a disabled package's credential survives a purge of a sibling" true without
  // a special case: a disabled package's consumers are still registered at boot, because registration
  // happens before the loader's disable branch.
  //
  // The registry row is only removed when the value goes. Removing it while another package consumes
  // the name would break that package's first write with an FK violation, which is a worse outcome
  // than keeping an unused entry.
  const credentials = assets.filter((a) => a.kind === 'credential').map((a) => a.identifier);
  const settings = assets.filter((a) => a.kind === 'setting').map((a) => a.identifier);
  const userCredentials = assets.filter((a) => a.kind === 'user_credential').map((a) => a.identifier);
  const userIntegrationSettings = assets
    .filter((a) => a.kind === 'user_integration_setting')
    .map((a) => a.identifier);

  const keyAssets: Array<{ kind: KeyKind; name: string }> = [
    ...credentials.map((name) => ({ kind: 'credential' as const, name })),
    ...settings.map((name) => ({ kind: 'setting' as const, name })),
    ...userCredentials.map((name) => ({ kind: 'user_credential' as const, name })),
    ...userIntegrationSettings.map((name) => ({ kind: 'user_integration_setting' as const, name })),
  ];

  const released: Array<{ kind: KeyKind; name: string }> = [];
  const CONSUMER_TABLE = 'key_consumers';

  for (const entry of keyAssets) {
    const survivors = dryRun
      ? // A dry run must not mutate anything, so it asks the same question without releasing first:
        // "do consumers exist other than this package?"
        (
          await db.withSystemScope((session) =>
            session.query<{ plugin_id: string }>(
              `select plugin_id from ${CONSUMER_TABLE}
                where kind = $1 and name = $2 and plugin_id <> $3
                order by plugin_id`,
              [entry.kind, entry.name, pluginId],
            ),
          )
        ).map((row) => row.plugin_id)
      : (
          await db.withSystemScope(async (session) => {
            await session.query(
              `delete from ${CONSUMER_TABLE} where kind = $1 and name = $2 and plugin_id = $3`,
              [entry.kind, entry.name, pluginId],
            );
            return session.query<{ plugin_id: string }>(
              `select plugin_id from ${CONSUMER_TABLE} where kind = $1 and name = $2 order by plugin_id`,
              [entry.kind, entry.name],
            );
          })
        ).map((row) => row.plugin_id);

    if (survivors.length > 0) {
      report.valuesKept.push({ kind: entry.kind, name: entry.name, usedBy: survivors });
      if (!dryRun) await reconcileKeptOwner(db, entry, survivors, pluginId);
      continue;
    }

    released.push(entry);
    if (dryRun) {
      // Claim the deletion in the report without performing it: the same lists the real run fills.
      if (entry.kind === 'credential') report.credentialsDeleted.push(entry.name);
      else if (entry.kind === 'setting') report.settingsDeleted.push(entry.name);
      continue;
    }

    if (entry.kind === 'credential') {
      await db.withSystemScope((session) =>
        session.query('delete from provider_credentials where name = $1', [entry.name]),
      );
      report.credentialsDeleted.push(entry.name);
    } else if (entry.kind === 'setting') {
      await db.withSystemScope((session) =>
        session.query('delete from orchestrator_settings where key = $1', [entry.name]),
      );
      report.settingsDeleted.push(entry.name);
    } else if (entry.kind === 'user_credential') {
      const rows = await db.withSystemScope((session) =>
        session.query('delete from user_credentials where name = $1 returning user_id', [entry.name]),
      );
      report.userValuesDeleted += rows.length;
    } else {
      const rows = await db.withSystemScope((session) =>
        session.query('delete from user_integration_settings where key = $1 returning user_id', [entry.name]),
      );
      report.userValuesDeleted += rows.length;
    }
  }

  // --- 3. registry rows ------------------------------------------------------------------------
  // Only for the names this purge actually released. Ordered after the values on purpose: the FKs
  // from 0113 mean this fails loudly if step 2 skipped anything, rather than leaving a registry row
  // nothing can use.
  if (!dryRun) {
    const deleted = await db.withSystemScope(async (session) => {
      let total = 0;
      const registries: Array<[string, string, KeyKind]> = [
        ['setting_keys', 'key', 'setting'],
        ['credential_names', 'name', 'credential'],
        ['user_credential_names', 'name', 'user_credential'],
        ['user_integration_setting_keys', 'key', 'user_integration_setting'],
      ];
      for (const [table, column, kind] of registries) {
        const names = released.filter((entry) => entry.kind === kind).map((entry) => entry.name);
        if (names.length === 0) continue;
        const rows = await session.query(
          `delete from ${quoteIdent(table)} where ${quoteIdent(column)} = any ($1::text[]) returning ${quoteIdent(column)}`,
          [names],
        );
        total += rows.length;
      }
      return total;
    });
    report.registryDeleted = deleted;
  }

  // --- 4. drop or empty ----------------------------------------------------------------------
  for (const asset of ordered) {
    if (report.tablesAbsent.includes(asset.identifier)) continue;
    const droppable = assets.find(
      (a) => a.kind === 'table' && a.identifier === asset.identifier,
    )?.droppable ?? true;
    if (dryRun) {
      (droppable ? report.tablesDropped : report.tablesEmptied).push(asset.identifier);
      continue;
    }
    if (droppable) {
      await db.withSystemScope((session) => session.query(`drop table if exists ${quoteIdent(asset.identifier)}`));
      report.tablesDropped.push(asset.identifier);
    } else {
      // Emptied, not dropped: a surviving table holds an FK into it. Reported so the reason is not a
      // mystery later.
      report.tablesEmptied.push(asset.identifier);
      report.notes.push(
        `${asset.identifier} was emptied rather than dropped — another table holds a foreign key into it.`,
      );
    }
  }

  // --- 5. bookkeeping -------------------------------------------------------------------------
  if (!dryRun) {
    const ledger = await db.withSystemScope((session) =>
      session.query('delete from applied_migrations where plugin_id = $1 returning filename', [pluginId]),
    );
    report.ledgerForgotten = ledger.length;

    const version = await db.withSystemScope((session) =>
      session.query('delete from plugin_data_version where plugin_id = $1 returning plugin_id', [pluginId]),
    );
    report.versionForgotten = version.length > 0;

    // The enablement row is deliberately NOT deleted: after a purge the package's own default should
    // apply again, and "no row" is exactly that. Deleting it is the correct reset.
    await db.withSystemScope((session) =>
      session.query('delete from plugin_state where plugin_id = $1', [pluginId]),
    );
  }

  // --- 6. files -------------------------------------------------------------------------------
  for (const asset of assets.filter((a) => a.kind === 'file')) {
    const target = resolveFileAsset(asset.identifier);
    if (!target) {
      report.filesKept.push(asset.identifier);
      report.notes.push(
        `${asset.identifier} was kept: its environment variable is unset here, or the path escapes that mount.`,
      );
      continue;
    }
    if (!existsSync(target.path)) {
      report.filesKept.push(asset.identifier);
      report.notes.push(`${asset.identifier} was kept: ${target.path} does not exist.`);
      continue;
    }
    if (dryRun) {
      report.filesDeleted.push(target.path);
      continue;
    }
    rmSync(target.path, { recursive: true, force: true });
    report.filesDeleted.push(target.path);
  }

  return report;
}

/** One-screen rendering of a report, for a CLI. Kept beside the sequence so a new field cannot be
 *  added without someone seeing whether it needs saying. */
export function formatPurgeReport(report: PurgeReport): string {
  const lines: string[] = [];
  const prefix = report.dryRun ? 'would purge' : 'purged';
  lines.push(`plugin ${report.pluginId}: ${prefix}`);

  if (report.refused) {
    lines.push('  REFUSED — nothing was changed. Dependents to remove first:');
    for (const blocker of report.blockers) {
      lines.push(`    ${blocker.identifier} ← ${blocker.dependents.join(', ')}`);
    }
  }

  if (report.tablesDropped.length) lines.push(`  tables dropped:  ${report.tablesDropped.join(', ')}`);
  if (report.tablesEmptied.length) lines.push(`  tables emptied:  ${report.tablesEmptied.join(', ')}`);
  if (report.tablesAbsent.length) lines.push(`  tables absent:   ${report.tablesAbsent.join(', ')}`);
  const rowSummary = Object.entries(report.rowsDeleted);
  if (rowSummary.length) {
    lines.push(`  rows removed:    ${rowSummary.map(([table, count]) => `${table} ${count}`).join(', ')}`);
  }
  if (report.credentialsDeleted.length) lines.push(`  credentials:     ${report.credentialsDeleted.join(', ')}`);
  if (report.settingsDeleted.length) lines.push(`  settings:        ${report.settingsDeleted.join(', ')}`);
  for (const kept of report.valuesKept) {
    // Named rather than counted: "removed 3 credentials" while silently keeping one is the report
    // nobody trusts. The consumer list is what tells an admin whether the keep is expected.
    lines.push(
      `  kept ${kept.kind} ${kept.name} — still used by ${kept.usedBy.join(', ')}`,
    );
  }
  if (report.userValuesDeleted) lines.push(`  member values:   ${report.userValuesDeleted}`);
  if (report.registryDeleted) lines.push(`  registry rows:   ${report.registryDeleted}`);
  if (report.ledgerForgotten) lines.push(`  ledger rows:     ${report.ledgerForgotten} (a reinstall re-runs them)`);
  if (report.versionForgotten) lines.push('  data version:    forgotten (an older build may be installed again)');
  if (report.filesDeleted.length) lines.push(`  files removed:   ${report.filesDeleted.join(', ')}`);
  if (report.filesKept.length) lines.push(`  files kept:      ${report.filesKept.join(', ')}`);

  for (const note of report.notes) lines.push(`  note: ${note}`);
  return lines.join('\n');
}

/** `plugin_assets.droppable` is set by whichever migration adds an FK into a package table. Exposed
 *  so that migration can be written as a two-liner rather than rediscovering this shape. */
export function droppableSql(pluginId: string, table: string, droppable: boolean): string {
  return (
    `update plugin_assets set droppable = ${droppable ? 'true' : 'false'} ` +
    `where plugin_id = '${pluginId}' and kind = 'table' and identifier = '${table}';`
  );
}

export type { PluginAsset };
