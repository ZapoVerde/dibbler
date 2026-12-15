/**
 * @file frontend/src/api/clientAdminConnections.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — credentials, active profile, LLM/image/grounding connections and decision models
 * @description
 * The admin configuration surface for what the app talks to: the write-only credential store, the
 * active chat profile and its fallbacks, every named connection family, the model catalogs used by
 * the pickers, and decision-model rows. Everything here is static-admin-key gated.
 *
 * The three connection families share one shape on purpose (list/create/update/delete/activate),
 * so they stay together rather than splintering by URL prefix.
 *
 * @api-declaration
 * adminListCredentials, adminSetCredential, adminGetActiveProfile, adminSetActiveProfile,
 * adminSetGroundingFallback, adminListModelsForProfile, adminSetChatFallback
 * adminListConnections, adminCreateConnection, adminUpdateConnection, adminDeleteConnection,
 * adminActivateConnection, adminListConnectionModels, adminListDraftConnectionModels,
 * adminListConnectionProviders, adminTestConnection
 * adminListImageConnections, adminCreateImageConnection, adminUpdateImageConnection,
 * adminDeleteImageConnection, adminActivateImageConnection
 * adminListGroundingConnections, adminCreateGroundingConnection, adminUpdateGroundingConnection,
 * adminDeleteGroundingConnection, adminActivateGroundingConnection — the deep-research registry
 * adminListVisionConnections, adminCreateVisionConnection, adminUpdateVisionConnection,
 * adminDeleteVisionConnection, adminActivateVisionConnection — the vision-reader registry
 * adminListVisionConnections, adminCreateVisionConnection, adminUpdateVisionConnection,
 * adminDeleteVisionConnection, adminActivateVisionConnection
 * adminListDecisionModels, adminCreateDecisionModel, adminUpdateDecisionModel,
 * adminDeleteDecisionModel, adminTestDecisionModel
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, adminJson, authHeaders, parseErrorBody } from './clientHttp';
import type { ActiveProfileSetting, ConnectionCatalogInput, ConnectionTestResult, CreateConnectionInput, CreateEmbeddingSpaceInput, CredentialSummary, DecisionModelSummary, EmbeddingSpaceSummary, EmbeddingSpacesResponse, EmbeddingTransferSummary, GroundingConnectionSummary, ImageConnectionSummary, LlmConnectionSummary, ProfileModelsResult, UpdateConnectionInput, VisionConnectionSummary } from './types';

/** adminKey is null under Cloudflare Access SSO — httpServer.ts's isAdminAuthorized trusts any
 *  Access identity that already cleared the hostname, same as the deployment routes, so no
 *  manually-typed admin key is needed there. Only deployments without Access configured (or
 *  non-browser callers) need to supply the static DIBBLER_ADMIN_API_KEY. */
export async function adminListCredentials(adminKey: string | null): Promise<CredentialSummary[]> {
  const res = await fetch('/v1/admin/credentials', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  const body = (await res.json()) as { credentials: CredentialSummary[] };
  return body.credentials;
}

/** Resolves once saved — no restart, no polling; the shared provider resolves the key on its next
 *  call (io/llm/liveProvider.ts). */
export async function adminSetCredential(name: string, value: string, adminKey: string | null): Promise<void> {
  const res = await fetch('/v1/admin/credentials', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ name, value }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** The connection picker's current state — which named DIBBLER_LLM_PROFILES entry is active,
 *  and every selectable name. */
export async function adminGetActiveProfile(adminKey: string | null): Promise<ActiveProfileSetting> {
  const res = await fetch('/v1/admin/settings', { headers: authHeaders(adminKey) });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<ActiveProfileSetting>;
}

/** Sets the deployment chat default. No restart: the next turn resolves the active row live.
 *  supportsVision updates this connection's own capability flag when provided. */
export async function adminSetActiveProfile(
  connectionId: string,
  model: string,
  adminKey: string | null,
  supportsVision?: boolean,
  fallbackConnectionId?: string | null,
): Promise<void> {
  const res = await fetch('/v1/admin/settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({
      connectionId,
      model,
      ...(supportsVision !== undefined ? { supportsVision } : {}),
      ...(fallbackConnectionId !== undefined ? { fallbackConnectionId } : {}),
    }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** Sets the Grounding family's fallback row. null clears it. No restart: the web plugin resolves
 *  it only after the active row fails. */
export async function adminSetGroundingFallback(connectionId: string | null, adminKey: string | null): Promise<void> {
  const res = await fetch('/v1/admin/settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ fallbackGroundingConnectionId: connectionId }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

/** The model catalog for one named connection — even one that isn't currently active — so the
 *  Connections tab can populate its model dropdown as soon as a profile is picked, before switching
 *  to it. defaultModel is that profile's own static config model, a sensible pre-selection. */
export async function adminListModelsForProfile(profileName: string, adminKey: string | null): Promise<ProfileModelsResult> {
  const res = await fetch(`/v1/admin/settings/models?profile=${encodeURIComponent(profileName)}`, {
    headers: authHeaders(adminKey),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.json() as Promise<ProfileModelsResult>;
}

export async function adminListConnections(adminKey: string | null): Promise<LlmConnectionSummary[]> {
  return (await adminJson<{ connections: LlmConnectionSummary[] }>('/v1/admin/connections', adminKey)).connections;
}

export async function adminCreateConnection(body: CreateConnectionInput, adminKey: string | null): Promise<LlmConnectionSummary> {
  return adminJson('/v1/admin/connections', adminKey, { method: 'POST', body });
}

export async function adminUpdateConnection(id: string, body: UpdateConnectionInput, adminKey: string | null): Promise<LlmConnectionSummary> {
  return adminJson(`/v1/admin/connections/${encodeURIComponent(id)}`, adminKey, { method: 'POST', body });
}

export async function adminDeleteConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/connections/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminActivateConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/connections/${encodeURIComponent(id)}/activate`, adminKey, { method: 'POST', body: {} });
}

/** Sets the chat fallback connection. null clears it. */
export async function adminSetChatFallback(connectionId: string | null, adminKey: string | null): Promise<void> {
  const res = await fetch('/v1/admin/settings', {
    method: 'POST',
    headers: { ...authHeaders(adminKey), 'content-type': 'application/json' },
    body: JSON.stringify({ fallbackConnectionId: connectionId }),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
}

export async function adminListConnectionModels(id: string, adminKey: string | null): Promise<ProfileModelsResult> {
  return adminJson(`/v1/admin/connections/${encodeURIComponent(id)}/models`, adminKey);
}

/** The catalog for a draft that has not been saved yet. Shared-credential kinds resolve their key
 *  server-side; per-row kinds send the draft's own base URL/key so New can browse before Save. */
export async function adminListDraftConnectionModels(
  body: ConnectionCatalogInput,
  adminKey: string | null,
): Promise<ProfileModelsResult> {
  return adminJson('/v1/admin/connections/catalog', adminKey, { method: 'POST', body });
}

export async function adminListConnectionProviders(
  id: string,
  modelId: string,
  adminKey: string | null,
): Promise<{ providers: { name: string; tag: string; quantization?: string; pricing?: { prompt: string; completion: string } }[] }> {
  return adminJson(
    `/v1/admin/connections/${encodeURIComponent(id)}/providers?model=${encodeURIComponent(modelId)}`,
    adminKey,
  );
}

export async function adminTestConnection(id: string, adminKey: string | null): Promise<ConnectionTestResult> {
  return adminJson(`/v1/admin/connections/${encodeURIComponent(id)}/test`, adminKey, { method: 'POST', body: {} });
}

export async function adminListImageConnections(adminKey: string | null): Promise<ImageConnectionSummary[]> {
  return (await adminJson<{ connections: ImageConnectionSummary[] }>('/v1/admin/image-connections', adminKey)).connections;
}

export async function adminCreateImageConnection(body: Record<string, unknown>, adminKey: string | null): Promise<ImageConnectionSummary> {
  return adminJson('/v1/admin/image-connections', adminKey, { method: 'POST', body });
}

export async function adminUpdateImageConnection(id: string, body: Record<string, unknown>, adminKey: string | null): Promise<ImageConnectionSummary> {
  return adminJson(`/v1/admin/image-connections/${encodeURIComponent(id)}`, adminKey, { method: 'POST', body });
}

export async function adminDeleteImageConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/image-connections/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminActivateImageConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/image-connections/${encodeURIComponent(id)}/activate`, adminKey, { method: 'POST', body: {} });
}

export async function adminListGroundingConnections(adminKey: string | null): Promise<GroundingConnectionSummary[]> {
  return (await adminJson<{ connections: GroundingConnectionSummary[] }>('/v1/admin/grounding-connections', adminKey)).connections;
}

export async function adminCreateGroundingConnection(body: Record<string, unknown>, adminKey: string | null): Promise<GroundingConnectionSummary> {
  return adminJson('/v1/admin/grounding-connections', adminKey, { method: 'POST', body });
}

export async function adminUpdateGroundingConnection(id: string, body: Record<string, unknown>, adminKey: string | null): Promise<GroundingConnectionSummary> {
  return adminJson(`/v1/admin/grounding-connections/${encodeURIComponent(id)}`, adminKey, { method: 'POST', body });
}

export async function adminDeleteGroundingConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/grounding-connections/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminActivateGroundingConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/grounding-connections/${encodeURIComponent(id)}/activate`, adminKey, { method: 'POST', body: {} });
}

export async function adminListVisionConnections(adminKey: string | null): Promise<VisionConnectionSummary[]> {
  return (await adminJson<{ connections: VisionConnectionSummary[] }>('/v1/admin/vision-connections', adminKey)).connections;
}

export async function adminCreateVisionConnection(body: Record<string, unknown>, adminKey: string | null): Promise<VisionConnectionSummary> {
  return adminJson('/v1/admin/vision-connections', adminKey, { method: 'POST', body });
}

export async function adminUpdateVisionConnection(id: string, body: Record<string, unknown>, adminKey: string | null): Promise<VisionConnectionSummary> {
  return adminJson(`/v1/admin/vision-connections/${encodeURIComponent(id)}`, adminKey, { method: 'POST', body });
}

export async function adminDeleteVisionConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/vision-connections/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminActivateVisionConnection(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/vision-connections/${encodeURIComponent(id)}/activate`, adminKey, { method: 'POST', body: {} });
}

export async function adminListDecisionModels(adminKey: string | null): Promise<DecisionModelSummary[]> {
  return (await adminJson<{ models: DecisionModelSummary[] }>('/v1/admin/decision-models', adminKey)).models;
}

export async function adminCreateDecisionModel(body: Record<string, unknown>, adminKey: string | null): Promise<DecisionModelSummary> {
  return adminJson('/v1/admin/decision-models', adminKey, { method: 'POST', body });
}

export async function adminUpdateDecisionModel(id: string, body: Record<string, unknown>, adminKey: string | null): Promise<DecisionModelSummary> {
  return adminJson(`/v1/admin/decision-models/${encodeURIComponent(id)}`, adminKey, { method: 'POST', body });
}

export async function adminDeleteDecisionModel(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/decision-models/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminTestDecisionModel(id: string, adminKey: string | null): Promise<{ ok: boolean; latencyMs: number; result?: unknown; error?: string }> {
  return adminJson(`/v1/admin/decision-models/${encodeURIComponent(id)}/test`, adminKey, { method: 'POST', body: {} });
}

/** Embedding spaces and their resumable transfers (db/migrations/0127). Activating a space plans a
 *  transfer — it does not switch search. The response carries the estimate so the card can say what
 *  will run before Start is pressed. */
export async function adminListEmbeddingSpaces(adminKey: string | null): Promise<EmbeddingSpacesResponse> {
  return adminJson('/v1/admin/embedding-spaces', adminKey);
}

export async function adminCreateEmbeddingSpace(
  body: CreateEmbeddingSpaceInput,
  adminKey: string | null,
): Promise<EmbeddingSpaceSummary> {
  return adminJson('/v1/admin/embedding-spaces', adminKey, { method: 'POST', body });
}

export async function adminDeleteEmbeddingSpace(id: string, adminKey: string | null): Promise<void> {
  await adminJson(`/v1/admin/embedding-spaces/${encodeURIComponent(id)}`, adminKey, { method: 'DELETE' });
}

export async function adminActivateEmbeddingSpace(
  id: string,
  adminKey: string | null,
): Promise<EmbeddingTransferSummary> {
  const body = await adminJson<{ transfer: EmbeddingTransferSummary }>(
    `/v1/admin/embedding-spaces/${encodeURIComponent(id)}/activate`,
    adminKey,
    { method: 'POST', body: {} },
  );
  return body.transfer;
}

export async function adminStartEmbeddingTransfer(
  transferId: string,
  adminKey: string | null,
): Promise<EmbeddingTransferSummary> {
  const body = await adminJson<{ transfer: EmbeddingTransferSummary }>(
    `/v1/admin/embedding-transfers/${encodeURIComponent(transferId)}/start`,
    adminKey,
    { method: 'POST', body: {} },
  );
  return body.transfer;
}

export async function adminCancelEmbeddingTransfer(
  transferId: string,
  adminKey: string | null,
): Promise<EmbeddingTransferSummary> {
  const body = await adminJson<{ transfer: EmbeddingTransferSummary }>(
    `/v1/admin/embedding-transfers/${encodeURIComponent(transferId)}/cancel`,
    adminKey,
    { method: 'POST', body: {} },
  );
  return body.transfer;
}

export async function adminPauseEmbeddingTransfer(
  transferId: string,
  adminKey: string | null,
): Promise<EmbeddingTransferSummary> {
  const body = await adminJson<{ transfer: EmbeddingTransferSummary }>(
    `/v1/admin/embedding-transfers/${encodeURIComponent(transferId)}/pause`,
    adminKey,
    { method: 'POST', body: {} },
  );
  return body.transfer;
}
