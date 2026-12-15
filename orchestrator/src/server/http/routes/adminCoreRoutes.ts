/**
 * @file orchestrator/src/server/http/routes/adminCoreRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the admin routes that gate individually
 * @description
 * Credentials, the deployment chat default, the connection registry dispatcher, and household
 * membership. Each of these gates itself with withAdmin rather than being caught by a family
 * prefix, because their paths are exact and their bodies are their own — that individual gate is
 * preserved verbatim here, including the 401 body.
 *
 * The Users tab's routes live here too (server/admin/usersRoutes.ts): list, create, patch, revoke
 * access, and the explicit Cloudflare Access sync pair. Two orderings in that block are
 * load-bearing — `POST /v1/admin/users` must be matched as an exact url before the
 * `/v1/admin/users/` prefix, and `DELETE .../access` before the generic `:id` route — so they are
 * asserted in verify-http-routing.mjs rather than left to reading order alone.
 *
 * The connection families (connections, image-connections, grounding-connections,
 * decision-models, vision-settings, decision-settings) are one prefix-matched route that delegates
 * to server/admin/router.ts, which is the module that knows each family's segment grammar. A 404
 * from the router is still a 404 here rather than falling through to some later route.
 *
 * @api-declaration
 * adminCoreRoutes() — credentials, settings, connections, users
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { routeConnectionAdmin } from '../../admin/router.js';
import {
  handleAdminCredentialsList,
  handleAdminCredentialsSet,
  handleAdminSettingsGet,
  handleAdminSettingsModels,
  handleAdminSettingsSet,
} from '../../admin/credentialsRoutes.js';
import {
  handleAdminPluginsList,
  handleAdminPluginsSet,
} from '../../admin/pluginRoutes.js';
import {
  handleAdminAccessConfigGet,
  handleAdminAccessConfigSet,
  handleAdminAccessSyncApply,
  handleAdminAccessSyncGet,
  handleAdminUserCreate,
  handleAdminUserRevokeAccess,
  handleAdminUsersList,
  handleAdminUserUpdate,
} from '../../admin/usersRoutes.js';
import { decodePathSegment, sendJson } from '../../httpUtils.js';
import { withAdmin } from './adminGate.js';
import { route, type Route } from './route.js';

/** Extracts the id from `/v1/admin/users/<id>/access`, or undefined for any other url. Kept as one
 *  function so the route predicate and the handler cannot disagree about what they matched. */
function userAccessIdFrom(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const path = new URL(url, 'http://placeholder').pathname;
  const prefix = '/v1/admin/users/';
  if (!path.startsWith(prefix) || !path.endsWith('/access')) return undefined;
  const id = path.slice(prefix.length, -'/access'.length);
  return id ? decodePathSegment(id) : undefined;
}

export function adminCoreRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/credentials',
      withAdmin(async (_req, res, deps) => {
        await handleAdminCredentialsList(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/credentials',
      withAdmin(async (req, res, deps) => {
        await handleAdminCredentialsSet(req, res, deps);
      }),
    ),
    // Plugin enablement. Admin-gated like every other route in this family, and deployment-wide by
    // construction: the tool registry is built once per process, so there is no per-member answer
    // to give. See docs/modularity.md §4.
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/plugins',
      withAdmin(async (_req, res, deps) => {
        await handleAdminPluginsList(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/plugins',
      withAdmin(async (req, res, deps) => {
        await handleAdminPluginsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/settings',
      withAdmin(async (_req, res, deps) => {
        await handleAdminSettingsGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/settings',
      withAdmin(async (req, res, deps) => {
        await handleAdminSettingsSet(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url?.startsWith('/v1/admin/settings/models'),
      withAdmin(async (req, res, deps) => {
        await handleAdminSettingsModels(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.url?.startsWith('/v1/admin/connections')
        || req.url?.startsWith('/v1/admin/image-connections')
        || req.url?.startsWith('/v1/admin/grounding-connections')
        || req.url?.startsWith('/v1/admin/vision-connections')
        || req.url?.startsWith('/v1/admin/decision-models')
        || req.url?.startsWith('/v1/admin/embedding-spaces')
        || req.url?.startsWith('/v1/admin/embedding-transfers')
        || req.url === '/v1/admin/vision-settings'
        || req.url === '/v1/admin/decision-settings',
      withAdmin(async (req, res, deps) => {
        if (await routeConnectionAdmin(req, res, deps)) return;
        sendJson(res, 404, { error: 'not found' });
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/users',
      withAdmin(async (_req, res, deps) => {
        await handleAdminUsersList(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/users',
      withAdmin(async (req, res, deps) => {
        await handleAdminUserCreate(req, res, deps);
      }),
    ),
    // Exact `/v1/admin/users/:id/access` before the `:id` prefix, the same "specific before
    // general" rule the rest of this registry follows.
    route(
      (req) =>
        req.method === 'DELETE' && Boolean(userAccessIdFrom(req.url)),
      withAdmin(async (req, res, deps) => {
        await handleAdminUserRevokeAccess(res, deps, userAccessIdFrom(req.url)!);
      }),
    ),
    route(
      (req) =>
        // The `/access` suffix is a different resource (revocation), so it must not be read as a
        // member id by this generic patch route. Checked on the pathname so a query string cannot
        // smuggle it past this guard.
        req.method === 'POST'
        && req.url?.startsWith('/v1/admin/users/')
        && !new URL(req.url, 'http://placeholder').pathname.endsWith('/access'),
      withAdmin(async (req, res, deps) => {
        const userId = decodePathSegment(new URL(req.url, 'http://placeholder').pathname.slice('/v1/admin/users/'.length));
        if (!userId) {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        await handleAdminUserUpdate(req, res, deps, userId);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/access-sync',
      withAdmin(async (_req, res, deps) => {
        await handleAdminAccessSyncGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/access-sync',
      withAdmin(async (req, res, deps) => {
        await handleAdminAccessSyncApply(req, res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/admin/access-config',
      withAdmin(async (_req, res, deps) => {
        await handleAdminAccessConfigGet(res, deps);
      }),
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/access-config',
      withAdmin(async (req, res, deps) => {
        await handleAdminAccessConfigSet(req, res, deps);
      }),
    ),
  ];
}
