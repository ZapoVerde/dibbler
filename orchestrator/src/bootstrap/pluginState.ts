/**
 * @file orchestrator/src/bootstrap/pluginState.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — reads and writes per-add-on enablement
 * @description
 * Backs `plugin_state` (db/migrations/0115_plugin_state.sql). Two jobs, and the second is the one
 * with a trap in it.
 *
 * **Reading** is trivial: `enabledIds()` returns the set the loader should skip, resolved as
 * "an explicit row wins, otherwise the package's own enabledByDefault". A package with no row and
 * no `enabledByDefault` is therefore OFF, which is the default this whole design rests on.
 *
 * **Seeding** is the trap. A .sql migration runs on a brand-new volume through
 * docker-entrypoint-initdb.d as well as on an existing database, so a seed there would give every
 * fresh install all the add-ons — the opposite of default-off. The only reliable discriminator is
 * data: does this database already hold an install? `seedEstablishedDatabase` asks that question
 * and, when the answer is yes and the table is empty, enables every package that is currently
 * present. That preserves the behaviour of an existing deployment across the deploy that
 * introduces the switch, and does nothing at all on a fresh volume.
 *
 * It is idempotent: a non-empty table is never touched, so an install that has deliberately
 * disabled everything keeps that decision across restarts.
 *
 * No reasoning here — it moves a set of ids in and out of a table (principles.md §8).
 *
 * @api-declaration
 * createPluginStateStore(db) → .enabledRows(), .set(pluginId, enabled, updatedBy),
 *   .setMany(entries, updatedBy), .seed(ids)
 * resolveDisabled({ rows, packages }) — pure: which package ids the loader should skip
 * seedEstablishedDatabase(store, ids, { hasHousehold, hasRows }) — seeds only when it is safe
 * decideEnablement({ store, defaults, hasHousehold }) — read, seed, resolve, in that order
 * databaseHasHousehold(db) — the discriminator: a real member row exists
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via withSystemScope; the resolver is pure)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';

export interface PluginStateRow {
  pluginId: string;
  enabled: boolean;
}

export interface PluginStateStore {
  /** Every explicit row. Absence means "not configured", which is not the same as "disabled". */
  enabledRows(): Promise<PluginStateRow[]>;
  set(pluginId: string, enabled: boolean, updatedBy?: string | null): Promise<void>;
  /** One transaction for a whole enable/disable save. Optional so a verification fake can keep the
   *  single-row method; the live apply path uses it when present, which is what keeps a multi-box
   *  save from committing half a generation. */
  setMany?(entries: readonly PluginStateRow[], updatedBy?: string | null): Promise<void>;
  /** Insert-only: an existing row is never overwritten. */
  seed(enabledIds: readonly string[]): Promise<number>;
}

export function createPluginStateStore(db: PostgresClient): PluginStateStore {
  return {
    async enabledRows() {
      const rows = await db.withSystemScope((session) =>
        session.query<{ plugin_id: string; enabled: boolean }>(
          'select plugin_id, enabled from plugin_state order by plugin_id',
        ),
      );
      return rows.map((row) => ({ pluginId: row.plugin_id, enabled: row.enabled }));
    },

    async set(pluginId, enabled, updatedBy = null) {
      await db.withSystemScope((session) =>
        session.query(
          `insert into plugin_state (plugin_id, enabled, updated_by, updated_at)
           values ($1, $2, $3, now())
           on conflict (plugin_id) do update
             set enabled = excluded.enabled,
                 updated_by = excluded.updated_by,
                 updated_at = now()`,
          [pluginId, enabled, updatedBy],
        ),
      );
    },

    async setMany(entries, updatedBy = null) {
      if (entries.length === 0) return;
      // One scope is one transaction. A batch that fails partway rolls back, so the table never
      // describes half of the generation the process is about to run.
      await db.withSystemScope(async (session) => {
        for (const entry of entries) {
          await session.query(
            `insert into plugin_state (plugin_id, enabled, updated_by, updated_at)
             values ($1, $2, $3, now())
             on conflict (plugin_id) do update
               set enabled = excluded.enabled,
                   updated_by = excluded.updated_by,
                   updated_at = now()`,
            [entry.pluginId, entry.enabled, updatedBy],
          );
        }
      });
    },

    async seed(enabledIds) {
      if (enabledIds.length === 0) return 0;
      const placeholders = enabledIds.map((_, i) => `($${i + 1}, true)`).join(', ');
      await db.withSystemScope((session) =>
        session.query(
          `insert into plugin_state (plugin_id, enabled) values ${placeholders}
           on conflict (plugin_id) do nothing`,
          [...enabledIds],
        ),
      );
      return enabledIds.length;
    },
  };
}

export interface PackageDefaults {
  id: string;
  enabledByDefault?: boolean;
  /** Whether Settings offers a switch at all. A package with no checkbox is NOT a user choice: it
   *  is core by intent, and must always load. Treating "no checkbox" as "default off" would
   *  disable lists, notes, calendar and documents on a fresh install — the exact opposite of what
   *  the switch is for. */
  checkbox?: boolean;
}

export interface ResolveDisabledArgs {
  /** Every explicit row. Rows for packages no longer installed are ignored, not an error — their
   *  data may still be there (see the lifecycle rules in docs/modularity.md §11). */
  rows: readonly PluginStateRow[];
  packages: readonly PackageDefaults[];
}

/** Pure. Which package ids the loader must skip, given the table and each package's own default.
 *
 *  Three cases, in order:
 *    - no checkbox: never disabled. It is core by intent; there is no user choice to honour.
 *    - explicit row: that decision wins, in either direction.
 *    - no row: `enabledByDefault` decides, and its absence means off — so a new add-on is opt-in. */
export function resolveDisabled({ rows, packages }: ResolveDisabledArgs): { ids: Set<string>; unknown: string[] } {
  const explicit = new Map(rows.map((row) => [row.pluginId, row.enabled]));
  const installed = new Set(packages.map((pkg) => pkg.id));
  const ids = new Set<string>();

  for (const pkg of packages) {
    if (pkg.checkbox !== true) continue;
    const decided = explicit.get(pkg.id);
    const enabled = decided === undefined ? pkg.enabledByDefault === true : decided;
    if (!enabled) ids.add(pkg.id);
  }

  // A row naming a package that is no longer on disk is a leftover, not a problem worth failing
  // over: the package may have been uninstalled with its data deliberately kept.
  const unknown = [...explicit.keys()].filter((id) => !installed.has(id));

  return { ids, unknown };
}

/**
 * Enable every currently-installed package, but only on a database that already has an install in
 * it. On a fresh volume this does nothing, so a new install starts default-off.
 *
 * Returns the number of rows written, 0 when it declined to seed.
 */
export async function seedEstablishedDatabase(
  store: PluginStateStore,
  ids: readonly string[],
  options: { hasHousehold: boolean; hasRows: boolean },
): Promise<number> {
  if (!options.hasHousehold) return 0;
  if (options.hasRows) return 0;
  if (ids.length === 0) return 0;

  const written = await store.seed(ids);
  log.info(
    `plugin_state was empty on an established database — enabled ${written} installed add-on(s) to preserve behaviour ` +
      `(${ids.join(', ')}). Disable any you do not want in Settings → Plugins.`,
  );
  return written;
}

/**
 * The whole boot decision in one place, so the ordering that matters is testable rather than
 * implied by three call sites in the composition root:
 *
 *   1. read the rows
 *   2. seed — only on an established database with an empty table
 *   3. resolve from the rows that now exist
 *
 * Step 2 before step 3 is the whole point. Resolving first would give the boot that introduces the
 * switch a registry with every add-on missing — precisely the regression the seed exists to
 * prevent — and it would still write the right rows afterwards, so the damage would be a single
 * confusing boot rather than an obvious failure.
 */
export async function decideEnablement(args: {
  store: PluginStateStore;
  defaults: readonly PackageDefaults[];
  hasHousehold: boolean;
}): Promise<{ disabled: Set<string>; unknown: string[]; seeded: number }> {
  const before = await args.store.enabledRows();

  const seeded = await seedEstablishedDatabase(
    args.store,
    args.defaults.map((pkg) => pkg.id),
    { hasHousehold: args.hasHousehold, hasRows: before.length > 0 },
  );

  const rows = seeded > 0 ? await args.store.enabledRows() : before;
  const { ids, unknown } = resolveDisabled({ rows, packages: args.defaults });
  return { disabled: ids, unknown, seeded };
}

/** Does this database already hold an install? The seed discriminator, kept here so the SQL and
 *  the reason live together. The `system` row (0049) never counts — it is not a person. */
export async function databaseHasHousehold(db: PostgresClient): Promise<boolean> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ present: boolean }>(
      `select exists (
         select 1 from users where user_id <> '00000000-0000-0000-0000-000000000000'
       ) as present`,
    ),
  );
  return rows[0]?.present === true;
}
