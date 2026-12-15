/**
 * @file orchestrator/src/server/http/routes/meRoutes.ts
 * @stamp 2026-11-07
 * @architectural-role Orchestrator — the caller's own profile routes
 * @description
 * GET/PATCH /v1/me. User-scoped, never admin-gated: this is the Settings surface every member
 * owns. The handlers live in server/meRoutes.ts and resolve the caller themselves, so no body or
 * path field can name another member.
 *
 * @api-declaration
 * meRoutes() — GET and PATCH /v1/me
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleMeGet, handleMeUpdate } from '../../meRoutes.js';
import { route, type Route } from './route.js';

export function meRoutes(): Route[] {
  return [
    route(
      (req) => req.method === 'GET' && req.url === '/v1/me',
      handleMeGet,
    ),
    route(
      (req) => req.method === 'PATCH' && req.url === '/v1/me',
      handleMeUpdate,
    ),
  ];
}
