/**
 * @file orchestrator/src/server/admin/router.ts
 * @stamp 2026-11-19
 * @architectural-role Orchestrator — the /v1/admin connection-family dispatcher
 * @description
 * One first-match dispatcher for the six admin route families that share a shape: vision and
 * decision settings, then the five connection registries (text, image, grounding, vision, decision).
 * It answers true when it handled the request and false when the path is not one of its families, so
 * httpServer.ts can fall through to its plain 404 instead of guessing.
 *
 * Splitting the dispatch out with the handlers keeps the pairing visible: each family's segment
 * grammar (list/create, :id patch/delete, :id/activate, :id/models, :id/providers, :id/test) sits
 * one screen below the handler it selects. The caller has already applied isAdminAuthorized before
 * this runs — nothing here re-checks it, and nothing here reads a body.
 *
 * @api-declaration
 * routeConnectionAdmin(req, res, deps) — true when the request was handled
 *
 * @contract
 *   assertions:
 *     purity:          impure (dispatches to IO handlers)
 *     state_ownership: []
 *     external_io:     [whatever the selected handler does]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodePathSegment } from '../httpUtils.js';
import {
  handleAdminConnectionsActivate,
  handleAdminConnectionsCatalog,
  handleAdminConnectionsCreate,
  handleAdminConnectionsDelete,
  handleAdminConnectionsList,
  handleAdminConnectionsModels,
  handleAdminConnectionsProviders,
  handleAdminConnectionsTest,
  handleAdminConnectionsUpdate,
} from './llmConnectionsRoutes.js';
import {
  handleAdminImageConnectionsActivate,
  handleAdminImageConnectionsCreate,
  handleAdminImageConnectionsDelete,
  handleAdminImageConnectionsList,
  handleAdminImageConnectionsUpdate,
} from './imageConnectionsRoutes.js';
import {
  handleAdminGroundingConnectionsActivate,
  handleAdminGroundingConnectionsCreate,
  handleAdminGroundingConnectionsDelete,
  handleAdminGroundingConnectionsList,
  handleAdminGroundingConnectionsUpdate,
} from './groundingConnectionsRoutes.js';
import {
  handleAdminVisionConnectionsActivate,
  handleAdminVisionConnectionsCreate,
  handleAdminVisionConnectionsDelete,
  handleAdminVisionConnectionsList,
  handleAdminVisionConnectionsUpdate,
} from './visionConnectionsRoutes.js';
import {
  handleEmbeddingSpacesActivate,
  handleEmbeddingSpacesCreate,
  handleEmbeddingSpacesDelete,
  handleEmbeddingSpacesList,
  handleEmbeddingTransfersCancel,
  handleEmbeddingTransfersPause,
  handleEmbeddingTransfersStart,
} from './embeddingSpacesRoutes.js';
import {
  handleAdminDecisionModelsCreate,
  handleAdminDecisionModelsDelete,
  handleAdminDecisionModelsList,
  handleAdminDecisionModelsTest,
  handleAdminDecisionModelsUpdate,
  handleAdminDecisionSettingsGet,
  handleAdminDecisionSettingsSet,
  handleAdminVisionSettingsGet,
  handleAdminVisionSettingsSet,
} from './decisionModelsRoutes.js';
import type { AdminRouteDeps } from './deps.js';

export async function routeConnectionAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<boolean> {
  const url = new URL(req.url ?? '', 'http://placeholder');
  const path = url.pathname;
  const segments = path.split('/').filter(Boolean);
  if (segments[0] !== 'v1' || segments[1] !== 'admin') return false;

  if (path === '/v1/admin/vision-settings') {
    if (req.method === 'GET') await handleAdminVisionSettingsGet(res, deps);
    else if (req.method === 'POST') await handleAdminVisionSettingsSet(req, res, deps);
    else return false;
    return true;
  }
  if (path === '/v1/admin/decision-settings') {
    if (req.method === 'GET') await handleAdminDecisionSettingsGet(res, deps);
    else if (req.method === 'POST') await handleAdminDecisionSettingsSet(req, res, deps);
    else return false;
    return true;
  }

  const family = segments[2];
  if (family === 'embedding-spaces') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleEmbeddingSpacesList(res, deps);
      else if (req.method === 'POST') await handleEmbeddingSpacesCreate(req, res, deps);
      else return false;
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4 && req.method === 'DELETE') {
      await handleEmbeddingSpacesDelete(res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'activate') {
      await handleEmbeddingSpacesActivate(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'embedding-transfers') {
    const id = decodePathSegment(segments[3] ?? '');
    if (id === undefined) return false;
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'start') {
      await handleEmbeddingTransfersStart(res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'pause') {
      await handleEmbeddingTransfersPause(res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'cancel') {
      await handleEmbeddingTransfersCancel(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'connections') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleAdminConnectionsList(res, deps);
      else if (req.method === 'POST') await handleAdminConnectionsCreate(req, res, deps);
      else return false;
      return true;
    }
    if (segments.length === 4 && segments[3] === 'catalog' && req.method === 'POST') {
      await handleAdminConnectionsCatalog(req, res, deps);
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4) {
      if (req.method === 'POST') await handleAdminConnectionsUpdate(req, res, deps, id);
      else if (req.method === 'DELETE') await handleAdminConnectionsDelete(res, deps, id);
      else return false;
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'activate') {
      await handleAdminConnectionsActivate(res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'GET' && segments[4] === 'models') {
      await handleAdminConnectionsModels(res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'GET' && segments[4] === 'providers') {
      await handleAdminConnectionsProviders(req, res, deps, id);
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'test') {
      await handleAdminConnectionsTest(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'image-connections') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleAdminImageConnectionsList(res, deps);
      else if (req.method === 'POST') await handleAdminImageConnectionsCreate(req, res, deps);
      else return false;
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4) {
      if (req.method === 'POST') await handleAdminImageConnectionsUpdate(req, res, deps, id);
      else if (req.method === 'DELETE') await handleAdminImageConnectionsDelete(res, deps, id);
      else return false;
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'activate') {
      await handleAdminImageConnectionsActivate(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'grounding-connections') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleAdminGroundingConnectionsList(res, deps);
      else if (req.method === 'POST') await handleAdminGroundingConnectionsCreate(req, res, deps);
      else return false;
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4) {
      if (req.method === 'POST') await handleAdminGroundingConnectionsUpdate(req, res, deps, id);
      else if (req.method === 'DELETE') await handleAdminGroundingConnectionsDelete(res, deps, id);
      else return false;
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'activate') {
      await handleAdminGroundingConnectionsActivate(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'vision-connections') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleAdminVisionConnectionsList(res, deps);
      else if (req.method === 'POST') await handleAdminVisionConnectionsCreate(req, res, deps);
      else return false;
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4) {
      if (req.method === 'POST') await handleAdminVisionConnectionsUpdate(req, res, deps, id);
      else if (req.method === 'DELETE') await handleAdminVisionConnectionsDelete(res, deps, id);
      else return false;
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'activate') {
      await handleAdminVisionConnectionsActivate(res, deps, id);
      return true;
    }
    return false;
  }

  if (family === 'decision-models') {
    if (segments.length === 3) {
      if (req.method === 'GET') await handleAdminDecisionModelsList(res, deps);
      else if (req.method === 'POST') await handleAdminDecisionModelsCreate(req, res, deps);
      else return false;
      return true;
    }
    const id = decodePathSegment(segments[3]!);
    if (id === undefined) return false;
    if (segments.length === 4) {
      if (req.method === 'POST') await handleAdminDecisionModelsUpdate(req, res, deps, id);
      else if (req.method === 'DELETE') await handleAdminDecisionModelsDelete(res, deps, id);
      else return false;
      return true;
    }
    if (segments.length === 5 && req.method === 'POST' && segments[4] === 'test') {
      await handleAdminDecisionModelsTest(res, deps, id);
      return true;
    }
    return false;
  }

  return false;
}
