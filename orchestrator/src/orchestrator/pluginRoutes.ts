/**
 * @file orchestrator/src/orchestrator/pluginRoutes.ts
 * @stamp 2026-11-11
 * @architectural-role Orchestrator — composes the route registry from core families and packages
 * @description
 * The registry used to be a module-level `const routes: Route[]`. That is fine while every route
 * belongs to core, and impossible once a package owns one: the array has to be built after the
 * packages are loaded, from what they actually registered.
 *
 * So composition happens in two halves. `CORE_ROUTES` is the frozen, ordered core prefix — the part
 * whose order is behaviour, kept exactly as it was and asserted by verify-http-routing.mjs. A
 * package's routes are appended after it, in the order their families are declared. Appending is
 * deliberate rather than merging: a package route can only ever match something core did not, so a
 * new package cannot change the precedence of an existing path.
 *
 * Ordering within a package is the package's own business — the School package's `schoolRoutes`
 * keeps `/v1/seqta/communications/message` ahead of the `/v1/seqta/communications` prefix (its two
 * matchers are disjoint now, but reading them together is what makes that evident) — and passing
 * its array through untouched is what preserves that.
 *
 * `surfaces.routeFamilies` is checked against what the package registered, at boot, in
 * `pluginLoader.ts`: routes registered with no declared family produce a warning naming the
 * package, because the admin list would otherwise report it as having no routes. The reverse — a
 * declared family with no route behind it — is not caught here; the "core registers no route"
 * assertions in verify-http-routing.mjs are what notice a family left behind in core.
 *
 * @api-declaration
 * CORE_ROUTES — the ordered core route families, with the package-route slot marked
 * composeRoutes(pluginRoutes) — the full registry: core, then every package's routes
 * dispatch(req, res, deps) — first matching route's handler, or false when nothing matched
 *
 * @contract
 *   assertions:
 *     purity:          pure composition; dispatch is impure because the handlers are
 *     state_ownership: []
 *     external_io:     []
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpServerDeps } from '../server/http/deps.js';
import type { PluginRouteFamily } from './pluginLoader.js';
import { attachmentRoute, pluginCatalogRoute, staticRoutes, timezoneRoute, whoamiRoute } from '../server/http/routes/coreRoutes.js';
import { extensionRoutes } from '../server/http/routes/extensionRoutes.js';
import { modelRoutes, toolRoutes } from '../server/http/routes/compatRoutes.js';
import { usageRoutes } from '../server/http/routes/usageRoutes.js';
import { githubRoutes } from '../server/http/routes/githubRoutes.js';
import { meRoutes } from '../server/http/routes/meRoutes.js';
import { userIntegrationRoutes } from '../server/http/routes/userIntegrationRoutes.js';
import { whatsappRoutes } from '../server/http/routes/whatsappRoutes.js';
import { turnControlRoutes } from '../server/http/routes/turnControlRoutes.js';
import { visionRoutes } from '../server/http/routes/visionRoutes.js';
import { spineRoutes } from '../server/http/routes/spineRoutes.js';
import { chatRoutes } from '../server/http/routes/chatRoutes.js';
import { adminCoreRoutes } from '../server/http/routes/adminCoreRoutes.js';
import { adminSettingsRoutes } from '../server/http/routes/adminSettingsRoutes.js';
import { privateSectionsRoutes } from '../server/http/routes/privateSectionsRoutes.js';
import { routeMatches, type HttpRequest, type Route } from '../server/http/routes/route.js';

/**
 * The core route families, in the order that is the API's precedence.
 *
 * These are the families core still owns. The School package contributes `/v1/seqta/*` and
 * `/v1/school-calendar` at boot, appended after this prefix — every path there is a distinct prefix
 * no other family matches, which is what verify-http-routing.mjs asserts.
 */
export const CORE_ROUTES: Route[] = [
  ...staticRoutes(),
  ...whoamiRoute(),
  // The member-facing plugin catalogue. Sits beside whoami because it is the same kind of call: a
  // cheap, authenticated read the frontend makes once on load to know what to render.
  ...pluginCatalogRoute(),
  // The Extensions tab's catalogue: one entry per package with its declared fields and status. Also
  // member-facing, and separate from the menu's catalogue because it carries labels and help text the
  // menu has no use for (docs/extensions.md §5).
  ...extensionRoutes(),
  // The caller's own profile (Settings → My settings). User-scoped, so it is not part of the
  // admin families below and must be reachable by every authenticated member.
  ...meRoutes(),
  ...userIntegrationRoutes(),
  ...whatsappRoutes(),
  ...modelRoutes(),
  ...timezoneRoute(),
  ...usageRoutes(),
  ...githubRoutes(),
  ...turnControlRoutes(),
  ...attachmentRoute(),
  ...visionRoutes(),
  ...spineRoutes(),
  ...chatRoutes(),
  ...toolRoutes(),
  ...adminCoreRoutes(),
  ...adminSettingsRoutes(),
  // Private sections sits after the settings pairs rather than interleaved with them. Books and IRC
  // left this array: the Books package owns `/v1/books*`, `/v1/irc-*` (including `irc-settings` and
  // `irc-connections`) now, and contributes them at boot after the core prefix.
  ...privateSectionsRoutes(),
];

/**
 * The full registry: every core family, then every enabled package's routes.
 *
 * A package cannot reorder core, cannot shadow a core path (its routes come second, so core wins any
 * overlap), and is warned about at boot when it registers routes without declaring the family —
 * `pluginLoader.ts` does that check, not this file.
 */
export function composeRoutes(pluginRoutes: readonly PluginRouteFamily[] = []): Route[] {
  return [...CORE_ROUTES, ...pluginRoutes.flatMap((family) => family.routes)];
}

/** Runs the first matching route. False means nothing matched and the caller should 404. */
export async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
): Promise<boolean> {
  // A request that reached this server always has a url; the cast records that fact once rather
  // than making every handler re-establish it.
  const httpReq = req as HttpRequest;
  for (const candidate of deps.routes) {
    if (!routeMatches(httpReq, candidate)) continue;
    await candidate.run(httpReq, res, deps);
    return true;
  }
  return false;
}
