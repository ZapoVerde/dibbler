/**
 * @file orchestrator/src/server/http/routes/usageRoutes.ts
 * @stamp 2026-11-26
 * @architectural-role Orchestrator — the Usage tab's report routes
 * @description
 * GET /v1/usage, GET /v1/usage/tools, and GET /v1/usage/limits, with or without a query string.
 * The reports themselves (and the ?scope=household widening, which is the one place
 * users.is_admin is enforced for the first two) are server/usageServer.ts and
 * server/providerLimitsServer.ts; this is their placement only.
 *
 * `/v1/usage/limits` is matched before `/v1/usage` for the same reason `/v1/usage/tools` is: the
 * plain route compares the path exactly, but keeping the more specific one first is what makes the
 * order readable rather than incidental.
 *
 * @api-declaration
 * usageRoutes() — GET /v1/usage, GET /v1/usage/tools, GET /v1/usage/limits
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleUsageReport, handleToolUsageReport } from '../../usageServer.js';
import { handleProviderLimitsReport } from '../../providerLimitsServer.js';
import { route, type Route } from './route.js';

export function usageRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url?.split('?')[0] === '/v1/usage/limits',
      async (req, res, deps) => {
        await handleProviderLimitsReport(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url?.split('?')[0] === '/v1/usage/tools',
      async (req, res, deps) => {
        await handleToolUsageReport(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url?.split('?')[0] === '/v1/usage',
      async (req, res, deps) => {
        await handleUsageReport(req, res, deps);
      },
    ),
  ];
}
