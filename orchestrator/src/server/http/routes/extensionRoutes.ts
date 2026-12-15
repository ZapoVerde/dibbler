/**
 * @stamp 2026-11-12
 * @file orchestrator/src/server/http/routes/extensionRoutes.ts
 * @architectural-role Orchestrator — the member-facing Extensions routes
 * @description
 * `GET /v1/extensions` and `PUT /v1/me/credentials/:name`. Neither is admin-gated, and that is the
 * point: whether the Email add-on is working, what it needs, and a member's own token for it are all
 * things the affected person must be able to reach without an admin key (docs/extensions.md §5).
 *
 * Secret values never leave the GET. A shared secret reports `configured`; a non-secret household
 * setting reports its value because it is not a secret. `pluginExtensions.ts` owns that distinction,
 * and `meCredentialRoutes.ts` owns the four gates on the write; this file only matches paths.
 *
 * @api-declaration
 * extensionRoutes() — GET /v1/extensions, PUT /v1/me/credentials/<name>
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { authenticate, sendJson } from '../../httpUtils.js';
import { handleMyCredentialSet } from '../../meCredentialRoutes.js';
import { listExtensions } from '../../pluginExtensions.js';
import { route, type Route, type RouteHandler } from './route.js';

function pathOf(url: string): string {
  return url.split('?')[0];
}

export function extensionRoutes(): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && pathOf(req.url) === '/v1/extensions',
      handleExtensionsList,
    ),
    route(
      (req) => req.method === 'PUT' && pathOf(req.url).startsWith('/v1/me/credentials/'),
      handleExtensionCredentialSet,
    ),
  ];
}

/** Named rather than an inline closure so the routing verification can assert which handler owns a
 *  path — a wrapped or anonymous handler is invisible to it, which is how a route gets shadowed
 *  without anyone noticing. */
async function handleExtensionsList(
  req: Parameters<RouteHandler>[0],
  res: Parameters<RouteHandler>[1],
  deps: Parameters<RouteHandler>[2],
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'not authenticated' });
    return;
  }
  const extensions = await listExtensions(deps, userId);
  sendJson(res, 200, { extensions });
}

async function handleExtensionCredentialSet(
  req: Parameters<RouteHandler>[0],
  res: Parameters<RouteHandler>[1],
  deps: Parameters<RouteHandler>[2],
): Promise<void> {
  await handleMyCredentialSet(req, res, deps);
}
