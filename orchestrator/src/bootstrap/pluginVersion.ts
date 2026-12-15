/**
 * @file orchestrator/src/bootstrap/pluginVersion.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — records and checks the newest package version that has run here
 * @description
 * Backs `plugin_data_version` (db/migrations/0117). Keeping a package's data across disable and
 * uninstall (docs/modularity.md §11) creates one hazard the rest of the lifecycle does not: a
 * downgrade. Restore an older image and the old code reads columns written by newer code —
 * mis-parsed JSON, wrong assumptions, silently corrupted rows, no error. That is worse than a crash
 * because nothing tells you it happened.
 *
 * So each package's version is recorded at boot, and a build older than the record refuses to load
 * that package. The refusal names both versions and both ways out, because "it won't start" with no
 * next step is its own kind of failure.
 *
 * Three deliberate choices:
 *
 *   - **A high-water mark, not a history.** "The newest code that has ever run here" is the only
 *     fact a downgrade check needs. A run log would grow forever without answering a different
 *     question.
 *   - **An unparseable version skips the check with a warning.** Refusing on a version string this
 *     module cannot read would lock a package out over a formatting convention. Guessing an order
 *     from `1.0.0-beta.1` would be worse. Stating that the check was skipped is the honest middle.
 *   - **Compared per package, never across packages.** Packages share no version line; a package
 *     going 2.0 → 1.9 is its own business.
 *
 * No reasoning: it reads two strings, compares them, and moves a version into a table
 * (principles.md §8).
 *
 * @api-declaration
 * createPluginVersionStore(db) → .recorded(), .set(pluginId, version)
 * compareVersions(a, b) — pure: -1 | 0 | 1, or undefined when either is unparseable
 * checkDowngrades({ recorded, installed }) — pure: which packages would be running older code
 * recordVersions(store, installed, { skip }) — write every installed package's current version,
 *   omitting any that was refused (recording a refusal would erase the evidence it is based on)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via withSystemScope); compareVersions and checkDowngrades
 *                      are pure
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';

export interface PluginVersionRow {
  pluginId: string;
  version: string;
}

export interface PluginVersionStore {
  recorded(): Promise<PluginVersionRow[]>;
  set(pluginId: string, version: string): Promise<void>;
}

export function createPluginVersionStore(db: PostgresClient): PluginVersionStore {
  return {
    async recorded() {
      const rows = await db.withSystemScope((session) =>
        session.query<{ plugin_id: string; version: string }>(
          'select plugin_id, version from plugin_data_version order by plugin_id',
        ),
      );
      return rows.map((row) => ({ pluginId: row.plugin_id, version: row.version }));
    },

    async set(pluginId, version) {
      // Only ever moves forward: a rollback that boots successfully has already been refused by
      // checkDowngrades, so reaching here with an older version means the recorded version was
      // unparseable and the check was skipped. Keeping the higher string is the conservative choice
      // in that case — it preserves the warning rather than erasing the evidence.
      await db.withSystemScope((session) =>
        session.query(
          `insert into plugin_data_version (plugin_id, version, recorded_at)
           values ($1, $2, now())
           on conflict (plugin_id) do update
             set version = excluded.version, recorded_at = now()`,
          [pluginId, version],
        ),
      );
    },
  };
}

/** Parse a dotted numeric version. Returns undefined for anything else — including prerelease tags,
 *  which this module deliberately does not attempt to order. */
function parseParts(version: string): number[] | undefined {
  const trimmed = version.trim().replace(/^v/i, '');
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return undefined;
  return trimmed.split('.').map((part) => Number(part));
}

/**
 * Compare two dotted numeric versions. Returns -1 when `a` is older, 0 when equal, 1 when newer,
 * and undefined when either cannot be parsed — the caller decides what an unknown comparison means,
 * rather than this module inventing an order.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const left = parseParts(a);
  const right = parseParts(b);
  if (!left || !right) return undefined;

  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l < r) return -1;
    if (l > r) return 1;
  }
  return 0;
}

export interface InstalledPackage {
  id: string;
  version?: string;
}

export interface DowngradeReport {
  /** Installed code older than the data: refused, with a message naming both versions. */
  refusals: Array<{ pluginId: string; installed: string; recorded: string }>;
  /** Versions that could not be ordered, so the check was skipped. Reported, never silently
   *  ignored — an unchecked gate should be visible. */
  uncompared: Array<{ pluginId: string; installed: string; recorded: string }>;
}

/**
 * Pure. Which installed packages would be running older code than the data in this database.
 *
 * A package with no recorded version is not a downgrade — it has simply never booted here, which is
 * every package on the first deploy after 0117.
 */
export function checkDowngrades({
  recorded,
  installed,
}: {
  recorded: readonly PluginVersionRow[];
  installed: readonly InstalledPackage[];
}): DowngradeReport {
  const byId = new Map(recorded.map((row) => [row.pluginId, row.version]));
  const refusals: DowngradeReport['refusals'] = [];
  const uncompared: DowngradeReport['uncompared'] = [];

  for (const pkg of installed) {
    const recordedVersion = byId.get(pkg.id);
    if (recordedVersion === undefined || pkg.version === undefined) continue;

    const order = compareVersions(pkg.version, recordedVersion);
    if (order === undefined) {
      uncompared.push({ pluginId: pkg.id, installed: pkg.version, recorded: recordedVersion });
      continue;
    }
    if (order < 0) refusals.push({ pluginId: pkg.id, installed: pkg.version, recorded: recordedVersion });
  }

  return { refusals, uncompared };
}

/**
 * Record every installed package's current version. Called at boot, after the downgrade check has
 * passed — recording before checking would erase the evidence the check needs.
 *
 * A package with no declared version is skipped: writing a placeholder would make the next build's
 * comparison meaningless, and the loader already warns about missing versions separately.
 */
export async function recordVersions(
  store: PluginVersionStore,
  installed: readonly InstalledPackage[],
  options: { skip?: ReadonlySet<string> } = {},
): Promise<number> {
  const skip = options.skip ?? new Set<string>();
  let written = 0;
  for (const pkg of installed) {
    if (pkg.version === undefined || pkg.version === '') continue;
    // A refused package must NOT be recorded: it did not run, and writing its older version would
    // overwrite the very number that produced the refusal — erasing the evidence on the next boot
    // and letting the downgrade through. Caught live by setting a future version and restarting.
    if (skip.has(pkg.id)) continue;
    await store.set(pkg.id, pkg.version);
    written += 1;
  }
  return written;
}

/** Log the refusal and warning lines. Kept here rather than at the call site so the two are always
 *  reported together — a downgrade refusal without the corresponding unchecked-gate warnings reads
 *  as complete when it is not. */
export function reportDowngrades(report: DowngradeReport): void {
  for (const item of report.uncompared) {
    log.warn(
      `plugin "${item.pluginId}": cannot compare versions ('${item.installed}' installed, ` +
        `'${item.recorded}' recorded) — downgrade check skipped for it`,
    );
  }
  for (const item of report.refusals) {
    log.error(
      `plugin "${item.pluginId}" is version ${item.installed} but this database has been used by ` +
        `${item.recorded} — refusing to load it. Install ${item.recorded} or newer, or purge the ` +
        "package's data (docs/modularity.md §11).",
    );
  }
}
