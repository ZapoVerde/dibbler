/**
 * @file orchestrator/src/server/http/routes/spineRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the events and entities route definitions
 * @description
 * /v1/entities and /v1/events, the read surface over the projection spine. Both authenticate the
 * caller once and hand the resolved user_id to server/eventRoutes.ts, which is the module that
 * actually bounds and filters the reads.
 *
 * @api-declaration
 * spineRoutes() — /v1/entities and /v1/events
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleEntityRoutes, handleEventRoutes } from '../../eventRoutes.js';
import { authenticate, sendJson } from '../../httpUtils.js';
import { route, type Route } from './route.js';

export function spineRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.url === '/v1/entities' || req.url?.startsWith('/v1/entities/') || req.url?.startsWith('/v1/entities?'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleEntityRoutes(req, res, deps, userId, new URL(req.url, 'http://placeholder'));
      },
    ),
    route(
      (req) =>
        req.url === '/v1/events' || req.url?.startsWith('/v1/events/') || req.url?.startsWith('/v1/events?'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        await handleEventRoutes(req, res, deps, userId, new URL(req.url, 'http://placeholder'));
      },
    ),
  ];
}
