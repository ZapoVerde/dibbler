/**
 * @file orchestrator/src/server/http/routes/coreRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the static, health and identity routes
 * @description
 * The routes a freshly loaded page hits before anything else, plus two that exist for callers with
 * no session at all: the built SPA and its hashed assets, /healthz, /v1/whoami, /v1/timezone and
 * /v1/attachments/extract.
 *
 * These are exported as three arrays rather than one because their positions in the ordered
 * registry are not adjacent — /v1/models, /v1/usage and the whole turn-control family sit between
 * them — and the registry's order is its precedence. Splitting the module along the same seam the
 * registry already had keeps that order exactly as it was instead of inventing a new one.
 *
 * The SPA root compares `req.url.split('?')[0]`, not `req.url`: the Google OAuth callbacks and
 * their denied/error cases redirect back here as `/?google_calendar=connected` for the frontend to
 * read and clear, and an exact match would silently 404 every one of those redirects. The assets
 * route rejects any path containing `..` before touching the filesystem.
 *
 * @api-declaration
 * staticRoutes() — GET / and /assets/* plus /healthz
 * whoamiRoute() — GET /v1/whoami
 * timezoneRoute() — GET /v1/timezone
 * attachmentRoute() — POST /v1/attachments/extract
 *
 * @contract
 *   assertions:
 *     purity:          impure (serves files from the frontend dist directory)
 *     state_ownership: []
 *     external_io:     [the frontend dist/ directory, inbound HTTP]
 */

import {
  FRONTEND_DIST_DIR,
  SPA_CONTENT_SECURITY_POLICY,
  decodePathSegment,
  sendJson,
  serveStaticFile,
} from '../../httpUtils.js';
import { handleWorkspaceTimezoneGet, handleAttachmentExtract, handleWhoAmI } from '../../coreRoutes.js';
import { handlePluginCatalog } from '../../pluginCatalogRoutes.js';
import { route, type Route } from './route.js';

export function staticRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url?.split('?')[0] === '/',
      async (_req, res, _deps) => {
        await serveStaticFile(res, `${FRONTEND_DIST_DIR}/index.html`, {
          'content-security-policy': SPA_CONTENT_SECURITY_POLICY,
        });
      },
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url?.startsWith('/assets/'),
      async (req, res, _deps) => {
        const relativePath = decodePathSegment(req.url.slice('/assets/'.length));
        if (relativePath === undefined || relativePath.includes('..')) {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        await serveStaticFile(res, `${FRONTEND_DIST_DIR}/assets/${relativePath}`);
      },
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/healthz',
      async (_req, res, _deps) => {
        sendJson(res, 200, { status: 'ok' });
      },
    ),
  ];
}

/** The member-facing catalogue the app menu reads. Not admin-gated: whether a tab exists is
 *  visible to every member the moment they open the menu, and the real boundary is the tool
 *  registry, which already excludes a disabled package's tools. */
export function pluginCatalogRoute(): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && req.url === '/v1/plugins',
      async (req, res, deps) => {
        await handlePluginCatalog(req, res, deps);
      },
    ),
  ];
}

export function whoamiRoute(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/whoami',
      async (req, res, deps) => {
        await handleWhoAmI(req, res, deps);
      },
    ),
  ];
}

export function timezoneRoute(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/timezone',
      async (req, res, deps) => {
        await handleWorkspaceTimezoneGet(req, res, deps);
      },
    ),
  ];
}

export function attachmentRoute(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/attachments/extract',
      async (req, res, deps) => {
        await handleAttachmentExtract(req, res, deps);
      },
    ),
  ];
}
