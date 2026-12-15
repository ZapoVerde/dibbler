/**
 * @file orchestrator/src/server/http/routes/userIntegrationRoutes.ts
 * @stamp 2026-11-07
 * @architectural-role Orchestrator — the per-member integration routes
 * @description
 * /v1/me/integrations and its children: status, a Google consent URL, Notion token/data-source,
 * and disconnect. Every one resolves the caller first; none is admin-gated, because none may act
 * on another member's credential.
 *
 * The three Google callback paths stay exactly where the Google Cloud console expects them
 * (/v1/admin/google-{gmail,calendar,drive}/callback) but are no longer admin routes. They are
 * public by necessity — Google's redirect carries no API key — and are protected by the signed
 * state instead (io/oauthState.ts).
 *
 * @api-declaration
 * userIntegrationRoutes() — the /v1/me/integrations family plus the three Google callbacks
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import {
  handleGoogleIntegrationAuthUrl,
  handleGoogleIntegrationCallback,
  handleIntegrationDisconnect,
  handleMyIntegrationsGet,
  handleNotionIntegrationSet,
  isGoogleKind,
  isIntegrationKind,
} from '../../userIntegrationRoutes.js';
import { authenticate, sendJson } from '../../httpUtils.js';
import { route, type Route } from './route.js';

const AUTH_URL_RE = /^\/v1\/me\/integrations\/(gmail|calendar|drive)\/auth-url$/;
const DISCONNECT_RE = /^\/v1\/me\/integrations\/(gmail|calendar|drive|notion)$/;

function pathOf(url: string): string {
  return url.split('?')[0];
}

export function userIntegrationRoutes(): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && pathOf(req.url) === '/v1/me/integrations',
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleMyIntegrationsGet(res, deps, userId);
      },
    ),

    route(
      (req) => req.method === 'GET' && AUTH_URL_RE.test(pathOf(req.url)),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        const kind = AUTH_URL_RE.exec(pathOf(req.url))![1]!;
        if (!isGoogleKind(kind)) {
          sendJson(res, 400, { error: 'unknown integration' });
          return;
        }
        await handleGoogleIntegrationAuthUrl(res, deps, userId, kind);
      },
    ),

    route(
      (req) => req.method === 'POST' && pathOf(req.url) === '/v1/me/integrations/notion',
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleNotionIntegrationSet(req, res, deps, userId);
      },
    ),

    route(
      (req) => req.method === 'DELETE' && DISCONNECT_RE.test(pathOf(req.url)),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        const kind = DISCONNECT_RE.exec(pathOf(req.url))![1]!;
        if (!isIntegrationKind(kind)) {
          sendJson(res, 400, { error: 'unknown integration' });
          return;
        }
        await handleIntegrationDisconnect(res, deps, userId, kind);
      },
    ),

    // Public by design: Google's redirect. The state is the credential.
    route(
      (req) => {
        const path = pathOf(req.url);
        return req.method === 'GET'
          && (path === '/v1/admin/google-gmail/callback'
            || path === '/v1/admin/google-calendar/callback'
            || path === '/v1/admin/google-drive/callback');
      },
      handleGoogleIntegrationCallback,
    ),
  ];
}
