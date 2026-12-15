/**
 * @file orchestrator/src/server/http/routes/compatRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the OpenAI-compatible and OpenAPI-shaped route definitions
 * @description
 * /v1/models (so an OpenAI-API client can start a conversation at all), GET /v1/tools (discovery
 * metadata for the frontend picker) and the OpenAPI tool surface (/v1/tools/openapi.json, POST
 * /v1/tools/:name). The handlers live in server/compatRoutes.ts; this module is only their
 * placement in the ordered registry.
 *
 * Two arrays because /v1/models is deliberately early — it is one of the first things an
 * OpenAI-shaped client asks for — while the tool surface sits after the chat families.
 *
 * @api-declaration
 * modelRoutes() — GET /v1/models
 * toolRoutes() — GET /v1/tools, GET /v1/tools/openapi.json and POST /v1/tools/:name
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleModels, handleOpenApiSpec, handleToolCatalog, handleToolInvoke } from '../../compatRoutes.js';
import { decodePathSegment, sendJson } from '../../httpUtils.js';
import { route, type Route } from './route.js';

export function modelRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/models',
      async (_req, res, deps) => {
        await handleModels(res, deps);
      },
    ),
  ];
}

export function toolRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/tools',
      async (req, res, deps) => {
        await handleToolCatalog(req, res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'GET' && req.url === '/v1/tools/openapi.json',
      async (_req, res, deps) => {
        await handleOpenApiSpec(res, deps);
      },
    ),
    route(
      (req) =>
        req.method === 'POST' && req.url?.startsWith('/v1/tools/'),
      async (req, res, deps) => {
        const toolName = decodePathSegment(new URL(req.url, 'http://placeholder').pathname.slice('/v1/tools/'.length));
        if (toolName === undefined) {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        await handleToolInvoke(req, res, deps, toolName);
      },
    ),
  ];
}
