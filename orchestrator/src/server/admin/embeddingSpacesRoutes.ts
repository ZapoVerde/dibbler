/**
 * @file orchestrator/src/server/admin/embeddingSpacesRoutes.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the /v1/admin/embedding-spaces and -transfers surface
 * @description
 * The Connections tab's Embeddings family. Activate does NOT switch search: it plans a transfer and
 * returns its rows-missing-target and token estimate with status `pending`. That is the whole
 * contract the UI relies on — the pointer moves only when the transfer completes, and the same
 * endpoint can be pressed on the old space afterwards to restore its ranking without re-embedding.
 *
 * Starting and pausing are separate verbs because a person has to see the estimate first. Resume is
 * the same call as Start: the runner asks the database what is still missing, so a paused transfer
 * and a fresh one are the same operation with different counters.
 *
 * Errors are shaped for the UI: 404 for an unknown id, 409 for "already active" / "another transfer
 * open" / "already complete", 400 for a bad body. The service owns the reasons; this file only maps
 * them to status codes.
 *
 * @api-declaration
 * handleEmbeddingSpacesList(res, deps) — GET /v1/admin/embedding-spaces
 * handleEmbeddingSpacesCreate(req, res, deps) — POST /v1/admin/embedding-spaces
 * handleEmbeddingSpacesDelete(res, deps, id) — DELETE /v1/admin/embedding-spaces/:id
 * handleEmbeddingSpacesActivate(res, deps, id) — POST /v1/admin/embedding-spaces/:id/activate
 * handleEmbeddingTransfersStart(res, deps, id) — POST /v1/admin/embedding-transfers/:id/start
 * handleEmbeddingTransfersPause(res, deps, id) — POST /v1/admin/embedding-transfers/:id/pause
 * handleEmbeddingTransfersCancel(res, deps, id) — POST /v1/admin/embedding-transfers/:id/cancel
 *
 * @contract
 *   assertions:
 *     purity:          impure (space store and transfer planner IO)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJsonBody, sendBodyReadError, sendJson } from '../httpUtils.js';
import type { AdminRouteDeps } from './deps.js';

function toWireSpace(space: Awaited<ReturnType<AdminRouteDeps['embeddingSpaces']['listSpaces']>>[number]) {
  return {
    id: space.space_id,
    name: space.name,
    provider: space.provider,
    model: space.model,
    dimension: space.dimension,
    isActive: space.isActive,
    createdAt: space.created_at,
    activatedAt: space.activated_at,
    coverage: space.coverage,
    openTransfer: space.openTransfer,
  };
}

export async function handleEmbeddingSpacesList(res: ServerResponse, deps: AdminRouteDeps): Promise<void> {
  const [spaces, transfers] = await Promise.all([
    deps.embeddingSpaces.listSpaces(),
    deps.embeddingSpaces.listTransfers(),
  ]);
  sendJson(res, 200, { spaces: spaces.map(toWireSpace), transfers });
}

export async function handleEmbeddingSpacesCreate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AdminRouteDeps,
): Promise<void> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }
  if (typeof raw !== 'object' || raw === null) {
    sendJson(res, 400, { error: 'expected { name, provider, model, dimension }' });
    return;
  }
  const body = raw as Record<string, unknown>;
  if (
    typeof body.name !== 'string' ||
    typeof body.provider !== 'string' ||
    typeof body.model !== 'string' ||
    typeof body.dimension !== 'number'
  ) {
    sendJson(res, 400, { error: 'expected { name: string, provider: string, model: string, dimension: number }' });
    return;
  }
  try {
    const space = await deps.embeddingSpaces.createSpace({
      name: body.name,
      provider: body.provider,
      model: body.model,
      dimension: body.dimension,
    });
    sendJson(res, 201, {
      id: space.space_id,
      name: space.name,
      provider: space.provider,
      model: space.model,
      dimension: space.dimension,
      isActive: space.status === 'active',
      createdAt: space.created_at,
      activatedAt: space.activated_at,
      coverage: await deps.embeddingSpaces.coverageFor(space.space_id),
      openTransfer: null,
    });
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'failed to create the space' });
  }
}

export async function handleEmbeddingSpacesDelete(
  res: ServerResponse,
  deps: AdminRouteDeps,
  spaceId: string,
): Promise<void> {
  const result = await deps.embeddingSpaces.deleteSpace(spaceId);
  if (result === 'not_found') sendJson(res, 404, { error: 'embedding space not found' });
  else if (result === 'is_active') sendJson(res, 409, { error: 'activate a different space before deleting this one' });
  else if (result === 'has_open_transfer') sendJson(res, 409, { error: 'pause and cancel this space’s transfer by activating another space first' });
  else sendJson(res, 200, { deleted: true });
}

export async function handleEmbeddingSpacesActivate(
  res: ServerResponse,
  deps: AdminRouteDeps,
  spaceId: string,
): Promise<void> {
  try {
    const transfer = await deps.embeddingSpaces.activateSpace(spaceId);
    sendJson(res, 201, { transfer });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed to plan the transfer';
    const status = message === 'space not found' ? 404 : 409;
    sendJson(res, status, { error: message });
  }
}

export async function handleEmbeddingTransfersStart(
  res: ServerResponse,
  deps: AdminRouteDeps,
  transferId: string,
): Promise<void> {
  try {
    sendJson(res, 200, { transfer: await deps.embeddingSpaces.startTransfer(transferId) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed to start the transfer';
    sendJson(res, message === 'transfer not found' ? 404 : 409, { error: message });
  }
}

export async function handleEmbeddingTransfersCancel(
  res: ServerResponse,
  deps: AdminRouteDeps,
  transferId: string,
): Promise<void> {
  try {
    sendJson(res, 200, { transfer: await deps.embeddingSpaces.cancelTransfer(transferId) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed to cancel the transfer';
    sendJson(res, message === 'transfer not found' ? 404 : 409, { error: message });
  }
}

export async function handleEmbeddingTransfersPause(
  res: ServerResponse,
  deps: AdminRouteDeps,
  transferId: string,
): Promise<void> {
  try {
    sendJson(res, 200, { transfer: await deps.embeddingSpaces.pauseTransfer(transferId) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed to pause the transfer';
    sendJson(res, message === 'transfer not found' ? 404 : 409, { error: message });
  }
}
