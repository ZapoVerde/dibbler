/**
 * @file orchestrator/src/server/http/routes/privateSectionsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the private-sections password route definitions
 * @description
 * Two routes with deliberately different gates, which is the whole reason they are paired here:
 * GET /v1/private-sections is open to any authenticated member (the flagged member's own browser
 * must be able to ask "is a password set?" on mount), while POST /v1/admin/private-sections is
 * admin-only. Keeping them side by side makes that asymmetry obvious; splitting them across an
 * admin fragment and a core fragment would hide it.
 *
 * The read authenticates and discards the id on purpose — the answer is the same deployment-wide
 * value for everyone — whereas every other authenticated route in the registry passes the resolved
 * id to its handler.
 *
 * @api-declaration
 * privateSectionsRoutes() — GET /v1/private-sections, POST /v1/admin/private-sections
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { authenticate, sendJson } from '../../httpUtils.js';
import {
  handlePrivateSectionsGet,
  handlePrivateSectionsSet,
} from '../../privateSectionsRoutes.js';
import { withAdmin } from './adminGate.js';
import { route, type Route } from './route.js';

export function privateSectionsRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/private-sections',
      async (req, res, deps) => {
        if (!(await authenticate(req, deps.apiKeys, deps.accessIdentity))) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handlePrivateSectionsGet(res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url === '/v1/admin/private-sections',
      withAdmin(async (req, res, deps) => {
        await handlePrivateSectionsSet(req, res, deps);
      }),
    ),
  ];
}
