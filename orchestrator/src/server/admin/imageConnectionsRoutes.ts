/**
 * @file orchestrator/src/server/admin/imageConnectionsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — list, create, patch, delete and activate image-generation connections
 * @description
 * The /v1/admin/image-connections* surface behind Settings → Image generation. Same shape as the
 * text-connection routes, narrowed to what an image row carries (purpose, width/height, sampling
 * steps, CFG, sampler). Activation is per purpose, so deleting an active row is a 409 telling the
 * caller to activate a different connection for that purpose first — never a silent pick.
 *
 * io/imageConnections/ owns the rows and the activation invariant; this module only translates
 * requests into calls on it and outcomes into status codes.
 *
 * @api-declaration
 * handleAdminImageConnectionsList(res, deps) — GET /v1/admin/image-connections
 * handleAdminImageConnectionsCreate(req, res, deps) — POST /v1/admin/image-connections
 * handleAdminImageConnectionsUpdate(req, res, deps, id) — POST /v1/admin/image-connections/:id
 * handleAdminImageConnectionsDelete(res, deps, id) — DELETE /v1/admin/image-connections/:id
 * handleAdminImageConnectionsActivate(res, deps, id) — POST /v1/admin/image-connections/:id/activate
 *
 * @contract
 *   assertions:
 *     purity:          impure (image-connection store IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseImageConnectionCreate,
  parseImageConnectionUpdate,
} from '../connections/parsing.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminImageConnectionsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  sendJson(res, 200, { connections: await deps.imageConnections.list() });
}

export async function handleAdminImageConnectionsCreate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseImageConnectionCreate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name, kind, model, apiKey?, baseUrl?, purpose?, width?, height?, samplingSteps?, cfgScale?, samplerName? }' });
    return;
  }
  try {
    sendJson(res, 201, await deps.imageConnections.create(parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create image connection' });
  }
}

export async function handleAdminImageConnectionsUpdate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseImageConnectionUpdate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected an image-connection patch' });
    return;
  }
  try {
    const updated = await deps.imageConnections.update(id, parsed);
    if (!updated) {
      sendJson(res, 404, { error: 'image connection not found' });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to update image connection' });
  }
}

export async function handleAdminImageConnectionsDelete(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const result = await deps.imageConnections.remove(id);
  if (result === 'not_found') sendJson(res, 404, { error: 'image connection not found' });
  else if (result === 'is_active') sendJson(res, 409, { error: 'activate a different image connection for this purpose before deleting this one' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleAdminImageConnectionsActivate(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  if (!await deps.imageConnections.activate(id)) {
    sendJson(res, 404, { error: 'image connection not found' });
    return;
  }
  sendJson(res, 200, { status: 'active', connectionId: id });
}
