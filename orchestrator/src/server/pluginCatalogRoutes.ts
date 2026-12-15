/**
 * @file orchestrator/src/server/pluginCatalogRoutes.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the member-facing plugin catalogue
 * @description
 * `GET /v1/plugins` answers the one question the app menu needs: which add-ons does this workspace
 * have, and which views does each one contribute? Deliberately not the admin route
 * (`/v1/admin/plugins`), which answers a different question — what would turning this off do — and
 * returns tool names, dependency graphs and failure details a member has no use for.
 *
 * Two shapes, two audiences, and neither is a subset of the other:
 *
 *   admin   id, checkbox, enabled, requires, toolCount, error, recordedVersion …
 *   member  id, name, enabled, views[]
 *
 * Why this is not admin-gated: whether the Email tab exists is not a secret. It is visible to every
 * member the moment they open the menu, and gating the answer would leave the menu unable to describe
 * itself. Deleting a tab from the menu is not an access control either — the tools are already
 * absent from the registry, which is the real boundary.
 *
 * `enabled` is resolved from `plugin_state` plus the package's own `enabledByDefault`, the same rule
 * the loader applies, so the menu cannot disagree with what actually loaded. A package the loader
 * refused (version skew, bad import) reports `enabled: false` here even if the state row says on,
 * because what the menu must reflect is what is running.
 *
 * @api-declaration
 * handlePluginCatalog(res, deps) — GET /v1/plugins
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads plugin_state)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAdminIn } from '../io/users.js';
import { authenticate, isAdminAuthorized, sendJson } from './httpUtils.js';
import type { HttpServerDeps } from './http/deps.js';

/** One view an add-on contributes, as the menu needs it. */
export interface PluginViewSummary {
  /** The `SummonableType` the menu opens. */
  type: string;
  /** Internal sections this package owns within that view, when it owns only some of them. */
  sections: string[];
}

export interface PluginCatalogEntry {
  id: string;
  name: string;
  enabled: boolean;
  views: PluginViewSummary[];
  /** The loader's reason when this package failed to load, else null.
   *
   *  Present in the member-facing payload on purpose. A package that failed is not running, so its
   *  tab is gone and its tools are absent — and the only other place that fact appears is Settings →
   *  Plugins, which is admin-gated and behind an unlock. A member whose Email tab vanished would have
   *  no way to learn why. The name and a one-line reason are not a secret; what the package could
   *  have done is not described here. */
  error: string | null;
}

export async function handlePluginCatalog(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  // A static admin key is not a member id, but the catalogue is not privileged information: it is
  // the menu describing itself. Accepting it here is what lets an admin-key session see disabled
  // packages as disabled instead of receiving a 401 and rendering their static views anyway.
  const isAdmin =
    !userId &&
    (await isAdminAuthorized(
      req,
      deps.adminApiKey,
      deps.accessIdentity,
      (candidate) => deps.db.withSystemScope((session) => isAdminIn(session, candidate)),
    ));
  if (!userId && !isAdmin) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }

  const rows = await deps.pluginState.enabledRows();
  const decided = new Map(rows.map((row) => [row.pluginId, row.enabled]));

  const plugins: PluginCatalogEntry[] = deps.plugins
    .map((plugin) => {
      const info = plugin.info;
      const state = decided.get(info.id);
      // A package that failed to load is not "enabled", whatever the state row says: the menu must
      // describe what is running, not what was intended.
      const enabled =
        plugin.error === undefined &&
        (state === undefined ? info.enabledByDefault === true : state);

      return {
        id: info.id,
        name: info.name,
        enabled,
        views: (info.surfaces?.views ?? []).map((view) => ({
          type: view.type,
          sections: [...(view.sections ?? [])],
        })),
        error: plugin.error ?? null,
      };
    })
    // Every failed package is kept even if it contributes no view: a broken tools-only package is
    // still something the banner has to name. A healthy one that contributes no view is dropped,
    // because it cannot affect the menu and would be noise on a payload fetched on every load.
    .filter((entry) => entry.views.length > 0 || entry.error !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

  sendJson(res, 200, { plugins });
}
