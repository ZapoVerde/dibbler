/**
 * @file orchestrator/src/server/admin/visionConnectionsRoutes.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — list, create, patch, delete and activate vision connections
 * @description
 * The /v1/admin/vision-connections* surface behind Settings → Connections → Vision. Same shape as
 * the grounding routes: a vision row is just name + kind + model, because every kind authenticates
 * through a shared credential and its endpoint is canonical (io/visionConnections/policy.ts).
 * Activating a row is the single vision default; deleting the active row is a 409 telling the caller
 * to activate another first, never a silent pick.
 *
 * io/visionConnections/ owns the rows and the activation invariant; this module only translates
 * requests into calls on it and outcomes into status codes.
 *
 * @api-declaration
 * handleAdminVisionConnectionsList(res, deps) — GET /v1/admin/vision-connections
 * handleAdminVisionConnectionsCreate(req, res, deps) — POST /v1/admin/vision-connections
 * handleAdminVisionConnectionsUpdate(req, res, deps, id) — POST /v1/admin/vision-connections/:id
 * handleAdminVisionConnectionsDelete(res, deps, id) — DELETE /v1/admin/vision-connections/:id
 * handleAdminVisionConnectionsActivate(res, deps, id) — POST /v1/admin/vision-connections/:id/activate
 *
 * @contract
 *   assertions:
 *     purity:          impure (vision-connection store IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  parseVisionConnectionCreate,
  parseVisionConnectionUpdate,
} from '../connections/parsing.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminVisionConnectionsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [rows, primary, fallback] = await Promise.all([
    deps.visionConnections.list(),
    deps.settings.get('vision_model_id'),
    deps.settings.get('vision_fallback_model_id'),
  ]);
  // The Vision page stores its selection as "<connection-id>:<model>", so a row is the primary or
  // the fallback when its id is the left half of one of those pointers. Reported here rather than
  // derived in the browser so the two halves cannot disagree.
  const primaryId = primary ? primary.slice(0, Math.max(primary.indexOf(':'), 0)) : '';
  const fallbackId = fallback ? fallback.slice(0, Math.max(fallback.indexOf(':'), 0)) : '';
  sendJson(res, 200, {
    connections: rows.map((row) => ({
      ...row,
      isPrimary: row.id === primaryId,
      isFallback: row.id === fallbackId,
    })),
  });
}

export async function handleAdminVisionConnectionsCreate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseVisionConnectionCreate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name, kind, model } with kind one of opencode-go, opencode, gemini, openrouter' });
    return;
  }
  try {
    sendJson(res, 201, await deps.visionConnections.create(parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create vision connection' });
  }
}

export async function handleAdminVisionConnectionsUpdate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseVisionConnectionUpdate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected a vision-connection patch' });
    return;
  }
  try {
    const updated = await deps.visionConnections.update(id, parsed);
    if (!updated) {
      sendJson(res, 404, { error: 'vision connection not found' });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to update vision connection' });
  }
}

export async function handleAdminVisionConnectionsDelete(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const result = await deps.visionConnections.remove(id);
  if (result === 'not_found') sendJson(res, 404, { error: 'vision connection not found' });
  else if (result === 'is_active') sendJson(res, 409, { error: 'this is the active vision connection — activate another first' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleAdminVisionConnectionsActivate(res: ServerResponse, deps: AdminRouteDeps, id: string): Promise<void> {
  const activated = await deps.visionConnections.activate(id);
  if (!activated) {
    sendJson(res, 404, { error: 'vision connection not found' });
    return;
  }
  // Choosing a row as the default is also choosing it as the reader: the page's stored pointer is
  // what the reader resolves, so leaving it pointing at the previous row would make "Set as default"
  // look applied while images kept going somewhere else. The model half of the pointer comes from
  // the row so the two halves are written together, never in two steps.
  const row = (await deps.visionConnections.list()).find((candidate) => candidate.id === id);
  if (row) {
    await deps.settings.set('vision_model_id', `${row.id}:${row.model}`);
    if ((await deps.settings.get('vision_fallback_model_id')) === `${row.id}:${row.model}`) {
      await deps.settings.set('vision_fallback_model_id', '');
    }
  }
  sendJson(res, 200, { active: id });
}
