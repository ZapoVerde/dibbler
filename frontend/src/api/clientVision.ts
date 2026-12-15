/**
 * @file frontend/src/api/clientVision.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — vision config, model catalogs, images, lines, thumbnails and ingest
 * @description
 * The Vision page's routes. Six are JSON and one returns image bytes: the thumbnail route is
 * auth-gated, so it comes back as a Blob the caller turns into an object URL rather than being
 * reachable by an <img src>.
 *
 * Admin-side vision settings (the default model/prompt rows) are in clientAdminSettings.ts; these
 * are the deployment-scoped page routes.
 *
 * @api-declaration
 * getVisionConfig, saveVisionConfig, ingestVisionImage, getVisionModels, getVisionImages,
 * getVisionLines, getVisionThumbnail
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type { VisionBalanceStatus, VisionConfig, VisionImageSummary, VisionImageType, VisionIngestResult, VisionLine, VisionProfileCatalog } from './types';

// --- Vision page (orchestrator/src/orchestrator/visionRoutes.ts) --------------
export async function getVisionConfig(apiKey: string | null): Promise<VisionConfig> {
  return jsonRequest<VisionConfig>('/v1/vision/config', apiKey);
}

export async function saveVisionConfig(
  apiKey: string | null,
  body: { prompt?: string; modelId?: string; fallbackModelId?: string | null },
): Promise<VisionConfig> {
  return jsonRequest<VisionConfig>('/v1/vision/config', apiKey, { method: 'POST', body });
}

export async function ingestVisionImage(
  apiKey: string | null,
  image: { mimeType: string; base64: string },
  sourceRef?: string,
): Promise<VisionIngestResult> {
  return jsonRequest<VisionIngestResult>('/v1/vision/ingest', apiKey, {
    method: 'POST',
    body: { image, ...(sourceRef ? { sourceRef } : {}) },
  });
}

/** Every configured connection's live model catalog, for the Vision page's pickers. A connection
 *  whose catalog can't be listed still appears, with `error` set and its configured model offered. */
export async function getVisionModels(apiKey: string | null): Promise<{ profiles: VisionProfileCatalog[] }> {
  return jsonRequest<{ profiles: VisionProfileCatalog[] }>('/v1/vision/models', apiKey);
}

export async function getVisionImages(
  apiKey: string | null,
  query: { type?: VisionImageType; status?: VisionBalanceStatus; limit?: number; before?: string } = {},
): Promise<{ images: VisionImageSummary[]; totals: { count: number; costUsd: number | null } }> {
  const params = new URLSearchParams();
  if (query.type) params.set('type', query.type);
  if (query.status) params.set('status', query.status);
  if (query.limit) params.set('limit', String(query.limit));
  if (query.before) params.set('before', query.before);
  const suffix = params.toString();
  return jsonRequest(`/v1/vision/images${suffix ? `?${suffix}` : ''}`, apiKey);
}

export async function getVisionLines(apiKey: string | null, imageId: string): Promise<VisionLine[]> {
  const body = await jsonRequest<{ lines: VisionLine[] }>(
    `/v1/vision/images/${encodeURIComponent(imageId)}/lines`,
    apiKey,
  );
  return body.lines;
}

/** Bytes, not JSON — the route is auth-gated, so an <img src> can't reach it directly. */
export async function getVisionThumbnail(apiKey: string | null, imageId: string): Promise<Blob> {
  const res = await fetch(`/v1/vision/images/${encodeURIComponent(imageId)}/thumbnail`, {
    headers: authHeaders(apiKey),
  });
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.blob();
}
