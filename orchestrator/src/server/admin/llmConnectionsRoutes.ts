/**
 * @file orchestrator/src/server/admin/llmConnectionsRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — full CRUD, activation, catalog and test for named text connections
 * @description
 * The /v1/admin/connections* surface: list, create, patch, delete, activate, and the three read
 * routes that reach a provider on the connection's behalf (models, provider list for one model,
 * and the connectivity test). POST /v1/admin/connections/catalog is the same model listing for a
 * draft the caller has not saved yet, which is why it takes its own kind/baseUrl/apiKey payload
 * instead of an id.
 *
 * Deleting the active row is a deliberate 409 rather than an implicit re-activation: which
 * connection the deployment talks to should never change as a side effect of a delete.
 *
 * A provider that cannot be reached is 502 — the request was fine, the upstream was not. A
 * malformed or rejected connection is 400. Neither store nor provider is owned here;
 * io/llmConnections/ is the owner.
 *
 * @api-declaration
 * handleAdminConnectionsList(res, deps) — GET /v1/admin/connections
 * handleAdminConnectionsCreate(req, res, deps) — POST /v1/admin/connections
 * handleAdminConnectionsUpdate(req, res, deps, id) — POST /v1/admin/connections/:id
 * handleAdminConnectionsDelete(res, deps, id) — DELETE /v1/admin/connections/:id
 * handleAdminConnectionsActivate(res, deps, id) — POST /v1/admin/connections/:id/activate
 * handleAdminConnectionsModels(res, deps, id) — GET /v1/admin/connections/:id/models
 * handleAdminConnectionsCatalog(req, res, deps) — POST /v1/admin/connections/catalog
 * handleAdminConnectionsProviders(req, res, deps, id) — GET /v1/admin/connections/:id/providers?model=
 * handleAdminConnectionsTest(res, deps, id) — POST /v1/admin/connections/:id/test
 *
 * @contract
 *   assertions:
 *     purity:          impure (connection store IO, provider HTTP on the read/test routes)
 *     state_ownership: []
 *     external_io:     [Postgres, the configured LLM provider APIs]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../../io/logger.js';
import { listModelsForConnection, listModelsForDraft, listProvidersForConnection } from '../connections/catalog.js';
import {
  parseConnectionCatalog,
  parseConnectionCreate,
  parseConnectionUpdate,
} from '../connections/parsing.js';
import { testConnection } from '../connections/test.js';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

export async function handleAdminConnectionsList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [rows, fallback] = await Promise.all([
    deps.llmConnections.list(),
    deps.settings.get('fallback_llm_connection_id'),
  ]);
  sendJson(res, 200, {
    connections: rows.map((row) => ({ ...row, isFallback: row.id === fallback })),
  });
}

export async function handleAdminConnectionsCreate(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseConnectionCreate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected { name, kind, model, apiKey?/copyApiKeyFrom?, baseUrl?, supportsVision?, providerOrder?, allowFallbacks?, quantizations? }' });
    return;
  }
  try {
    sendJson(res, 201, await deps.llmConnections.create(parsed));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create connection' });
  }
}

export async function handleAdminConnectionsUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
  connectionId: string,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const parsed = parseConnectionUpdate(raw);
  if (!parsed) {
    sendJson(res, 400, { error: 'expected a non-secret connection patch' });
    return;
  }
  try {
    const updated = await deps.llmConnections.update(connectionId, parsed);
    if (!updated) {
      sendJson(res, 404, { error: 'connection not found' });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to update connection' });
  }
}

export async function handleAdminConnectionsDelete(res: ServerResponse, deps: AdminRouteDeps, connectionId: string): Promise<void> {
  const result = await deps.llmConnections.remove(connectionId);
  if (result === 'not_found') sendJson(res, 404, { error: 'connection not found' });
  else if (result === 'is_active') sendJson(res, 409, { error: 'activate a different connection before deleting this one' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleAdminConnectionsActivate(res: ServerResponse, deps: AdminRouteDeps, connectionId: string): Promise<void> {
  if (!await deps.llmConnections.activate(connectionId)) {
    sendJson(res, 404, { error: 'connection not found' });
    return;
  }
  sendJson(res, 200, { status: 'active', connectionId });
}

export async function handleAdminConnectionsModels(res: ServerResponse, deps: AdminRouteDeps, connectionId: string): Promise<void> {
  try {
    const result = await listModelsForConnection(deps.llmConnections, connectionId);
    if (!result) {
      sendJson(res, 404, { error: 'connection not found' });
      return;
    }
    sendJson(res, 200, result);
  } catch (err) {
    log.error(`failed to list models for connection "${connectionId}"`, err);
    sendJson(res, 502, { error: 'failed to reach this connection to list its models' });
  }
}

/** The unsaved-connection catalog: same provider IO as /:id/models, but the caller supplies the
 *  draft kind (and, for per-row kinds, its base URL/key) instead of an existing row. */
export async function handleAdminConnectionsCatalog(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  const draft = parseConnectionCatalog(raw);
  if (!draft) {
    sendJson(res, 400, { error: 'expected { kind, baseUrl?, apiKey? }' });
    return;
  }
  try {
    sendJson(res, 200, await listModelsForDraft(deps.credentials, draft));
  } catch (err) {
    log.error(`failed to list models for a draft ${draft.kind} connection`, err);
    sendJson(res, 502, {
      error: err instanceof Error ? err.message : 'failed to reach this provider to list its models',
    });
  }
}

export async function handleAdminConnectionsProviders(req: IncomingMessage, res: ServerResponse, deps: AdminRouteDeps, connectionId: string): Promise<void> {
  const modelId = new URL(req.url ?? '', 'http://placeholder').searchParams.get('model');
  if (!modelId) {
    sendJson(res, 400, { error: 'expected a ?model=<id> query parameter' });
    return;
  }
  try {
    const result = await listProvidersForConnection(deps.llmConnections, connectionId, modelId);
    if (!result) {
      sendJson(res, 404, { error: 'connection not found' });
      return;
    }
    sendJson(res, 200, result);
  } catch (err) {
    log.error(`failed to list providers for connection "${connectionId}"`, err);
    sendJson(res, 502, { error: 'failed to reach this connection to list its providers' });
  }
}

export async function handleAdminConnectionsTest(res: ServerResponse, deps: AdminRouteDeps, connectionId: string): Promise<void> {
  try {
    const result = await testConnection(deps.llmConnections, connectionId, { db: deps.db, settings: deps.settings });
    if (!result) {
      sendJson(res, 404, { error: 'connection not found' });
      return;
    }
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to test connection' });
  }
}
