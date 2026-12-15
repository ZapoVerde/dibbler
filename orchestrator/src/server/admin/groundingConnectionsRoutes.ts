/**
 * @file orchestrator/src/server/admin/groundingConnectionsRoutes.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — list, create, patch, delete and activate grounding connections
 * @description
 * The /v1/admin/grounding-connections* surface behind Settings → Connections → Grounding. Same
 * shape as the image-connection routes without the per-purpose fields: a grounding row is just
 * name + kind + model, because its key is the shared `gemini_api_key` credential rather than a
 * per-row secret. Activating a row is the single research default; deleting the active row is a
 * 409 telling the caller to activate another first, never a silent pick.
 *
 * io/groundingConnections/ owns the rows and the activation invariant; this module only translates
 * requests into calls on it and outcomes into status codes.
 *
 * @api-declaration
 * handleAdminGroundingConnectionsList(res, deps) — GET /v1/admin/grounding-connections
 * handleAdminGroundingConnectionsCreate(req, res, deps) — POST /v1/admin/grounding-connections
 * handleAdminGroundingConnectionsUpdate(req, res, deps, id) — POST /v1/admin/grounding-connections/:id
 * handleAdminGroundingConnectionsDelete(res, deps, id) — DELETE /v1/admin/grounding-connections/:id
 * handleAdminGroundingConnectionsActivate(res, deps, id) — POST /v1/admin/grounding-connections/:id/activate
 *
 * @contract
 *   assertions:
 *     purity:          impure (grounding-connection store IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseGroundingConnectionCreate,
  parseGroundingConnectionUpdate,
} from '../connections/parsing.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminGroundingConnectionsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [rows, fallback] = await Promise.all([
    deps.groundingConnections.list(),
    deps.settings.get('fallback_grounding_connection_id'),
  ]);
  sendJson(res, 200, {
    connections: rows.map((row) => ({ ...row, isFallback: row.id === fallback })),
  });
}

export async function handleAdminGroundingConnectionsCreate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseGroundingConnectionCreate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name, kind, model }' });
    return;
  }
  try {
    sendJson(res, 201, await deps.groundingConnections.create(parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create grounding connection' });
  }
}

export async function handleAdminGroundingConnectionsUpdate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseGroundingConnectionUpdate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected a grounding-connection patch' });
    return;
  }
  try {
    const updated = await deps.groundingConnections.update(id, parsed);
    if (!updated) {
      sendJson(res, 404, { error: 'grounding connection not found' });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to update grounding connection' });
  }
}

export async function handleAdminGroundingConnectionsDelete(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const result = await deps.groundingConnections.remove(id);
  if (result === 'not_found') sendJson(res, 404, { error: 'grounding connection not found' });
  else if (result === 'is_active') sendJson(res, 409, { error: 'this is the active grounding connection — activate another first' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleAdminGroundingConnectionsActivate(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const activated = await deps.groundingConnections.activate(id);
  if (!activated) {
    sendJson(res, 404, { error: 'grounding connection not found' });
    return;
  }
  // Active and fallback must be distinct: an active row is never also the fallback the runtime
  // would try after it fails. Activating the current fallback clears the fallback pointer.
  if ((await deps.settings.get('fallback_grounding_connection_id')) === id) {
    await deps.settings.set('fallback_grounding_connection_id', '');
  }
  sendJson(res, 200, { active: id });
}
