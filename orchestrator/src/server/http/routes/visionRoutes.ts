/**
 * @file orchestrator/src/server/http/routes/visionRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role Orchestrator — the Vision page and analysis artifact routes
 * @description
 * Two prefix families that each authenticate the caller once and then dispatch on the path: the
 * stored Python-sandbox artifacts (/v1/artifacts/:id) and the Vision surface (/v1/vision/*).
 * Both live under one array because they were adjacent in the original table and neither overlaps
 * the other.
 *
 * The single authentication per family is deliberate and preserved: it resolves the user_id once
 * and passes it to the handler, so the handlers never re-read identity from a request.
 *
 * @api-declaration
 * visionRoutes() — /v1/artifacts/* and /v1/vision/*
 *
 * @contract
 *   assertions:
 *     purity:          pure (route descriptors only)
 *     state_ownership: []
 *     external_io:     []
 */

import { handleArtifactGet } from '../../artifactRoutes.js';
import {
  handleVisionConfigGet,
  handleVisionConfigSet,
  handleVisionImages,
  handleVisionIngest,
  handleVisionLines,
  handleVisionModels,
  handleVisionThumbnail,
} from '../../vision/visionRoutes.js';
import { authenticate, sendJson } from '../../httpUtils.js';
import { route, type Route } from './route.js';

export function visionRoutes(): Route[] {
  return [
    route(
      (req) =>
        req.url?.startsWith('/v1/artifacts/'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        const match = req.url.split('?')[0].match(/^\/v1\/artifacts\/([0-9a-f-]{36})$/i);
        if (req.method === 'GET' && match) {
          await handleArtifactGet(res, deps, userId, match[1]);
          return;
        }
        sendJson(res, 404, { error: 'not found' });
      },
    ),
    route(
      (req) =>
        req.url?.startsWith('/v1/vision/'),
      async (req, res, deps) => {
        const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
        if (!userId) {
          sendJson(res, 401, { error: 'missing or unrecognized API key' });
          return;
        }
        const path = req.url.split('?')[0];
        if (req.method === 'GET' && path === '/v1/vision/config') {
          await handleVisionConfigGet(res, deps);
          return;
        }
        if (req.method === 'POST' && path === '/v1/vision/config') {
          await handleVisionConfigSet(req, res, deps);
          return;
        }
        if (req.method === 'POST' && path === '/v1/vision/ingest') {
          await handleVisionIngest(req, res, deps, userId);
          return;
        }
        if (req.method === 'GET' && path === '/v1/vision/models') {
          await handleVisionModels(res, deps);
          return;
        }
        if (req.method === 'GET' && path === '/v1/vision/images') {
          await handleVisionImages(req, res, deps, userId);
          return;
        }
        const linesMatch = path.match(/^\/v1\/vision\/images\/([0-9a-f-]{36})\/lines$/i);
        if (req.method === 'GET' && linesMatch) {
          await handleVisionLines(res, deps, userId, linesMatch[1]);
          return;
        }
        const thumbMatch = path.match(/^\/v1\/vision\/images\/([0-9a-f-]{36})\/thumbnail$/i);
        if (req.method === 'GET' && thumbMatch) {
          await handleVisionThumbnail(res, deps, userId, thumbMatch[1]);
          return;
        }
        sendJson(res, 404, { error: 'not found' });
      },
    ),
  ];
}
