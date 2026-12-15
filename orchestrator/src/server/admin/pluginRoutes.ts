/**
 * @file orchestrator/src/server/admin/pluginRoutes.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the admin plugin list and its enable/disable write
 * @description
 * GET reports every package the current runtime generation loaded, with its state resolved from
 * `plugin_state` plus its `enabledByDefault`. POST answers 200 applied: the composition root builds
 * a candidate generation, commits the rows, swaps the registry, and restarts that generation's jobs.
 * No process exit, so another member's turn is never interrupted by an admin checkbox.
 *
 * Why the list comes from a boot-time snapshot rather than a fresh scan: the data a reader needs is
 * not on disk. It is what actually happened when `registerTools` ran — how many tools a package
 * contributed, whether its credential was configured, whether it threw. `loadPlugins` captures
 * that per package via `onDiscovered`, and the snapshot is what this route serves. Re-scanning here
 * would report a hypothetical rather than the running deployment.
 *
 * Counts are therefore facts from the live registry, and `surfaces` is the package's own claim.
 * Where they disagree the response carries both, because that disagreement is the honest answer to
 * "what does turning this off do?" — `web` contributes zero tools when no Brave key is configured,
 * and the UI must be able to say so instead of repeating the manifest.
 *
 * The write is deliberately bulk and validated server-side. Bulk because the UI is checkboxes plus
 * one Save. Server-side because the `requires` graph is the host's to enforce, not the browser's to
 * remember. The swap itself is the composition root's (bootstrap/tooling.ts): build first, then
 * commit, then replace the generation and restart its jobs. The old generation keeps serving until
 * that happens, so this route never has to stop the world.
 *
 * @api-declaration
 * handleAdminPluginsList(res, deps) — GET /v1/admin/plugins
 * handleAdminPluginsSet(req, res, deps) — POST /v1/admin/plugins
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the state store, rebuilds the runtime generation)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export interface PluginView {
  id: string;
  name: string;
  description: string;
  version: string | null;
  /** The PluginInfo contract the package declared, or null when it predates versioning. Shown in
   *  the admin list so "why was this refused?" has an answer on the page rather than in the log. */
  apiVersion: string | null;
  /** Whether Settings offers a checkbox at all. False for core capabilities still living in
   *  plugins/ (lists, checklists, calendar, documents) — they are not a choice, so they are not
   *  drawn as one. */
  checkbox: boolean;
  enabled: boolean;
  /** True when an explicit `plugin_state` row exists, i.e. this is a decision rather than a
   *  default. */
  decided: boolean;
  /** Manifest ids this package needs, and whether each is currently enabled. */
  requires: string[];
  requiresSatisfied: boolean;
  /** Live facts from the boot-time registry snapshot. */
  toolCount: number;
  toolNames: string[];
  hasJobs: boolean;
  /** Set when the package could not be loaded at all — a bad import, or a build older than this
   *  database's data (see bootstrap/pluginVersion.ts). Either way the package is visible rather
   *  than silently absent, and the string is the reason. */
  error: string | null;
  /** The version this database has been used by, when it is newer than what is installed. Null in
   *  every normal case; set only alongside `error` for a downgrade refusal, so the UI can say
   *  "install X or purge" rather than just "failed". */
  recordedVersion: string | null;
  /** The package's own claim, kept distinct from the counts above on purpose. */
  surfaces: {
    tools: boolean;
    jobs: boolean;
    routeFamilies: string[];
    views: { type: string; sections: string[] }[];
  };
}

export async function handleAdminPluginsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const discovered = deps.plugins ?? [];
  const rows = await deps.pluginState.enabledRows();
  const recordedByPlugin = new Map(
    (await deps.pluginVersions.recorded()).map((row) => [row.pluginId, row.version]),
  );
  const byId = new Map(rows.map((row) => [row.pluginId, row.enabled]));

  const enabledOf = (id: string, enabledByDefault: boolean | undefined): boolean => {
    const decided = byId.get(id);
    return decided === undefined ? enabledByDefault === true : decided;
  };

  const views: PluginView[] = discovered
    .map((plugin) => {
      const info = plugin.info;
      const requires = [...(info.requires ?? [])];
      return {
        id: info.id,
        name: info.name,
        description: info.description,
        version: info.version ?? null,
        apiVersion: info.apiVersion ?? null,
        checkbox: info.checkbox === true,
        enabled: enabledOf(info.id, info.enabledByDefault),
        decided: byId.has(info.id),
        requires,
        requiresSatisfied: requires.every((id) => enabledOf(id, discovered.find((p) => p.info.id === id)?.info.enabledByDefault)),
        toolCount: plugin.toolNames.length,
        toolNames: plugin.toolNames,
        hasJobs: plugin.hasJobs,
        error: plugin.error ?? null,
        recordedVersion: recordedByPlugin.get(info.id) ?? null,
        surfaces: {
          tools: info.surfaces?.tools === true,
          jobs: info.surfaces?.jobs !== undefined,
          routeFamilies: [...(info.surfaces?.routeFamilies ?? [])],
          views: (info.surfaces?.views ?? []).map((view) => ({
            type: view.type,
            sections: [...(view.sections ?? [])],
          })),
        },
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // A row for a package that is no longer installed is a leftover from an uninstall with data kept
  // (docs/modularity.md §11). Reported so it can be cleaned up rather than looking like data loss.
  const installed = new Set(discovered.map((plugin) => plugin.info.id));
  const orphaned = [...byId.keys()].filter((id) => !installed.has(id)).sort();

  sendJson(res, 200, { plugins: views, orphanedRows: orphaned });
}

interface PluginPatch {
  enabled?: string[];
  disabled?: string[];
}

function parsePatch(raw: unknown): PluginPatch | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const v = raw as Record<string, unknown>;
  const readIds = (key: string): string[] | undefined => {
    const value = v[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) return undefined;
    if (!value.every((entry) => typeof entry === 'string')) return undefined;
    return value as string[];
  };
  const enabled = readIds('enabled');
  const disabled = readIds('disabled');
  if (enabled === undefined && disabled === undefined) return undefined;
  if (v.enabled !== undefined && enabled === undefined) return undefined;
  if (v.disabled !== undefined && disabled === undefined) return undefined;
  return { ...(enabled ? { enabled } : {}), ...(disabled ? { disabled } : {}) };
}

export async function handleAdminPluginsSet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const patch = parsePatch(raw);
  if (!patch) {
    sendJson(res, 400, { error: 'expected { enabled?: string[], disabled?: string[] }, at least one' });
    return;
  }

  const enabledList = patch.enabled ?? [];
  const disabledList = patch.disabled ?? [];
  const overlap = enabledList.filter((id) => disabledList.includes(id));
  if (overlap.length > 0) {
    sendJson(res, 400, { error: `a plugin cannot be both enabled and disabled: ${overlap.join(', ')}` });
    return;
  }

  const discovered = deps.plugins ?? [];
  const byId = new Map(discovered.map((plugin) => [plugin.info.id, plugin]));

  // Only packages that opted into a checkbox may be switched. A core capability that still lives
  // in plugins/ has no meaningful off state, and accepting the write would silently disable code
  // the rest of the app assumes.
  const notSwitchable = [...enabledList, ...disabledList].filter((id) => byId.get(id)?.info.checkbox !== true);
  if (notSwitchable.length > 0) {
    const unknown = notSwitchable.filter((id) => !byId.has(id));
    const noCheckbox = notSwitchable.filter((id) => byId.has(id));
    sendJson(res, 400, {
      error: [
        unknown.length > 0 ? `unknown plugin id(s): ${unknown.join(', ')}` : '',
        noCheckbox.length > 0 ? `not switchable (core, no checkbox): ${noCheckbox.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; '),
    });
    return;
  }

  // The `requires` graph is enforced here, not in the browser. Disabling something another enabled
  // package needs would break it in a way nobody would connect to the checkbox they just ticked.
  const rows = await deps.pluginState.enabledRows();
  const decided = new Map(rows.map((row) => [row.pluginId, row.enabled]));
  const effective = (id: string): boolean => {
    if (disabledList.includes(id)) return false;
    if (enabledList.includes(id)) return true;
    const explicit = decided.get(id);
    if (explicit !== undefined) return explicit;
    return byId.get(id)?.info.enabledByDefault === true;
  };

  const broken: string[] = [];
  for (const plugin of discovered) {
    if (!effective(plugin.info.id)) continue;
    for (const dependency of plugin.info.requires ?? []) {
      if (!effective(dependency)) broken.push(`${plugin.info.id} needs ${dependency}`);
    }
  }
  if (broken.length > 0) {
    sendJson(res, 409, { error: `cannot disable: ${broken.join('; ')}` });
    return;
  }

  if (enabledList.length === 0 && disabledList.length === 0) {
    sendJson(res, 200, { status: 'unchanged' });
    return;
  }

  const apply = deps.applyPluginEnablement;
  if (!apply) {
    sendJson(res, 503, {
      error:
        'this deployment cannot apply plugin enablement live — the composition root did not provide ' +
        'applyPluginEnablement, so a restart would be required',
    });
    return;
  }

  const updatedBy = deps.actingAdminUserId ?? null;
  try {
    const { generation } = await apply({ enabled: enabledList, disabled: disabledList, updatedBy });
    log.info(
      `plugin state written by ${updatedBy ?? 'admin key'}: enabled [${enabledList.join(', ')}], ` +
        `disabled [${disabledList.join(', ')}] — runtime generation ${generation} is live`,
    );
    sendJson(res, 200, { status: 'applied', generation });
  } catch (err) {
    log.error(
      `plugin enablement change failed (enabled [${enabledList.join(', ')}], ` +
        `disabled [${disabledList.join(', ')}]) — the previous generation is still serving`,
      err,
    );
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'plugin enablement change failed',
    });
  }
}
