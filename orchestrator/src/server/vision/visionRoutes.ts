/**
 * @file orchestrator/src/server/vision/visionRoutes.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the /v1/vision read/write surface and image ingest
 * @description
 * The whole Vision feature behind one module: read/save the vision prompt and model selection,
 * list the live model catalog for the pickers, ingest one image through the vision reader, and
 * serve the resulting feed, its lines and its thumbnail.
 *
 * The model selection is a pointer into `vision_connections` (db/migrations/0150), not into the
 * chat registry: `<vision-connection-id>:<model>`. visionModelOptions is the single place that
 * turns those rows into picker options, and the resolver built in bootstrap/modelRuntime.ts reads
 * the same rows, so the page and the reader cannot disagree about what an id means.
 *
 * Ingest is the only route here that spends money. The per-request provider is gated
 * (principles.md §14), and the gate refuses to run outside a call context — it is what
 * attributes spend to a user and enforces agent-routine budgets. kind 'system' is the honest fit:
 * this is neither a chat turn nor a scheduled routine, and llm_calls.kind only allows the three.
 * taskId names the feature so vision spend is separable from chat's in that table.
 *
 * A provider failure is 502, not 500: the request was fine, the upstream wasn't, and nothing was
 * written — ingestImage throws before any insert, so the transaction rolled back. The fallback
 * model is for transport/quota failures only; a flagged receipt is a data result and is never
 * retried on another provider (visionProvider.ts).
 *
 * Thumbnails look the stored path up by id, user-scoped, and never accept a path from the request.
 *
 * Input bounds live at this boundary, not deeper: ingest refuses a base64 payload past the chat
 * lanes' own encoded-length ceiling (server/openai.ts), and the feed's `limit` must be a positive
 * integer. Both used to reach the provider or the pg driver as-is — an oversized image, or `NaN`
 * from `?limit=abc` — and surfaced as a 500 instead of a 400 naming the field.
 *
 * @api-declaration
 * handleVisionConfigGet(res, deps) — GET /v1/vision/config
 * handleVisionConfigSet(req, res, deps) — POST /v1/vision/config
 * handleVisionModels(res, deps) — GET /v1/vision/models
 * handleVisionIngest(req, res, deps, userId) — POST /v1/vision/ingest
 * handleVisionImages(req, res, deps, userId) — GET /v1/vision/images
 * handleVisionLines(res, deps, userId, imageId) — GET /v1/vision/images/:id/lines
 * handleVisionThumbnail(res, deps, userId, imageId) — GET /v1/vision/images/:id/thumbnail
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, filesystem image store, LLM vision call on ingest)
 *     state_ownership: []
 *     external_io:     [Postgres, the image store directory, the vision LLM]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { runWithCallContext } from '../../io/llm/callContext.js';
import { DEFAULT_HOUSEHOLD_TIMEZONE } from '../../io/orchestratorSettings.js';
import { getVisionConfig, saveVisionConfig } from '../../io/vision/visionConfig.js';
import type { VisionModelOption } from '../../io/vision/visionConfig.js';
import { listVisionImages, getVisionLines, MAX_LIMIT } from '../../io/vision/visionFeed.js';
import { ingestImage } from '../../io/vision/ingestImage.js';
import { createVisionReader } from '../../io/vision/visionProvider.js';
import { MAX_IMAGE_BASE64_LENGTH, MAX_IMAGE_BYTES } from '../openai.js';
import { readJsonBody, sendJson } from '../httpUtils.js';
import type { VisionRouteDeps } from './deps.js';

export async function visionModelOptions(deps: VisionRouteDeps): Promise<VisionModelOption[]> {
  const rows = await deps.visionConnections.list();
  return rows.map((connection) => ({
    id: `${connection.id}:${connection.model}`,
    connectionId: connection.id,
    connectionName: connection.name,
    model: connection.model,
    isActive: connection.isActive,
  }));
}

export async function visionConfigDeps(deps: VisionRouteDeps) {
  return { settings: deps.settings, models: await visionModelOptions(deps), imageDir: deps.visionImageDir };
}

export async function handleVisionConfigGet(res: ServerResponse, deps: VisionRouteDeps): Promise<void> {
  sendJson(res, 200, await getVisionConfig(await visionConfigDeps(deps)));
}

/** GET /v1/vision/models — every configured connection's real model catalog, for the pickers.
 *  Not part of /v1/admin: the Vision page reaches it with the page's own key (Cloudflare Access
 *  identity or an API key), same as the rest of /v1/vision, and a model list is not a secret. */
export async function handleVisionModels(res: ServerResponse, deps: VisionRouteDeps): Promise<void> {
  const options = await visionModelOptions(deps);
  const catalog = await deps.visionCatalog.list(
    options.map((option) => ({
      connectionId: option.connectionId,
      connectionName: option.connectionName,
      defaultModel: option.model,
    })),
  );
  sendJson(res, 200, { profiles: catalog });
}

export async function handleVisionConfigSet(req: IncomingMessage, res: ServerResponse, deps: VisionRouteDeps): Promise<void> {
  const raw = await readJsonBody(req);
  if (typeof raw !== 'object' || raw === null) {
    sendJson(res, 400, { error: 'expected { prompt?: string, modelId?: string }' });
    return;
  }
  const body = raw as Record<string, unknown>;
  if (body.prompt !== undefined && typeof body.prompt !== 'string') {
    sendJson(res, 400, { error: 'prompt must be a string' });
    return;
  }
  if (body.modelId !== undefined && (typeof body.modelId !== 'string' || body.modelId.length === 0)) {
    sendJson(res, 400, { error: 'modelId must be a non-empty string' });
    return;
  }
  if (
    body.fallbackModelId !== undefined &&
    body.fallbackModelId !== null &&
    (typeof body.fallbackModelId !== 'string' || body.fallbackModelId.length === 0)
  ) {
    sendJson(res, 400, { error: 'fallbackModelId must be a non-empty string or null' });
    return;
  }
  try {
    sendJson(res, 200, await saveVisionConfig(await visionConfigDeps(deps), {
      prompt: body.prompt as string | undefined,
      modelId: body.modelId as string | undefined,
      fallbackModelId: body.fallbackModelId as string | null | undefined,
    }));
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleVisionIngest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: VisionRouteDeps,
  userId: string,
): Promise<void> {
  const raw = await readJsonBody(req);
  if (typeof raw !== 'object' || raw === null) {
    sendJson(res, 400, { error: 'expected { image: { mimeType, base64 }, sourceRef? }' });
    return;
  }
  const body = raw as { image?: { mimeType?: unknown; base64?: unknown }; sourceRef?: unknown };
  const mimeType = body.image?.mimeType;
  const base64 = body.image?.base64;
  if (typeof mimeType !== 'string' || typeof base64 !== 'string' || !base64) {
    sendJson(res, 400, { error: 'image.mimeType and image.base64 are required' });
    return;
  }
  if (!mimeType.startsWith('image/')) {
    sendJson(res, 400, { error: 'only image attachments are supported' });
    return;
  }
  // Same encoded-length ceiling the chat lanes apply to an attached image (server/openai.ts), and
  // applied the same way: a string-length check before anything decodes the base64. Ingest spends
  // money per call and previously had no bound at all, so a hostile body could hand the provider an
  // arbitrarily large payload. The mime rule above stays as permissive as it was: only the length
  // was missing, and narrowing the accepted types here would reject uploads that work today on a
  // deployment with no image store configured (io/vision/imageStore.ts separately enforces the four
  // types it can persist).
  if (base64.length > MAX_IMAGE_BASE64_LENGTH) {
    const maxMb = Math.floor(MAX_IMAGE_BYTES / (1024 * 1024));
    sendJson(res, 400, { error: `image exceeds the ${maxMb}MB limit` });
    return;
  }

  const config = await getVisionConfig(await visionConfigDeps(deps));
  if (!config.modelId) {
    sendJson(res, 400, { error: 'no vision connection is configured — add one in Settings → Connections → Vision' });
    return;
  }
  // Primary plus optional fallback. The fallback is for transport/quota failures only — a flagged
  // receipt is a data result and is never retried on another provider (visionProvider.ts).
  const primaryLlm = await deps.llmForVisionModel(config.modelId);
  const fallbackLlm = config.fallbackModelId ? await deps.llmForVisionModel(config.fallbackModelId) : undefined;
  const reader = createVisionReader({
    primary: { id: config.modelId ?? 'primary', llm: primaryLlm },
    ...(config.fallbackModelId && fallbackLlm
      ? { fallback: { id: config.fallbackModelId, llm: fallbackLlm } }
      : {}),
    systemPrompt: config.prompt,
  });

  try {
    // The per-request provider is gated (principles.md §14), and the gate refuses to run outside
    // a call context — it is what attributes spend to a user and enforces agent-routine budgets.
    // kind 'system' is the honest fit: this is neither a chat turn nor a scheduled routine, and
    // llm_calls.kind only allows the three. taskId names the feature so vision spend is separable
    // from chat's in that table.
    const result = await runWithCallContext({ taskId: 'vision', kind: 'system', userId }, () =>
      deps.db.withUserScope(userId, async (session) => {
        const ingestion = await ingestImage(
          {
            reader,
            session,
            userId,
            systemPrompt: config.prompt,
            // Receipt times are local wall-clock; the zone comes from the deployment setting so a
            // 09:41 ticket isn't stored 8 hours off.
            timeZone: (await deps.settings.get('workspace_timezone')) ?? DEFAULT_HOUSEHOLD_TIMEZONE,
            storeImage: deps.visionStore
              ? (sha, mime, payload) => deps.visionStore!.save(sha, mime, payload)
              : undefined,
          },
          {
            image: { mimeType, base64 },
            sourceRef: typeof body.sourceRef === 'string' ? body.sourceRef : undefined,
          },
        );
        const lines = await getVisionLines(deps.db, userId, ingestion.imageId);
        return { ingestion, lines };
      }),
    );

    sendJson(res, 200, {
      imageId: result.ingestion.imageId,
      deduped: result.ingestion.deduped,
      status: result.ingestion.status,
      computedSum: result.ingestion.computedSum,
      difference: result.ingestion.difference,
      lineCount: result.ingestion.lineCount,
      imageType: result.ingestion.reading?.image_type ?? null,
      description: result.ingestion.reading?.description ?? null,
      descriptionDetailed: result.ingestion.reading?.description_detailed ?? null,
      provider: result.ingestion.provider ?? null,
      fellBack: result.ingestion.fellBack ?? false,
      lines: result.lines,
    });
  } catch (err) {
    // Provider failure or a missing tool call: the request was fine, the upstream wasn't. Nothing
    // was written — ingestImage throws before any insert, so the transaction rolled back.
    sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
  }
}

export async function handleVisionImages(
  req: IncomingMessage,
  res: ServerResponse,
  deps: VisionRouteDeps,
  userId: string,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const query: { imageType?: 'receipt' | 'document' | 'scene'; balanceStatus?: 'ok' | 'flagged' | 'unverified'; limit?: number; before?: string } = {};
  const type = url.searchParams.get('type');
  if (type === 'receipt' || type === 'document' || type === 'scene') query.imageType = type;
  const status = url.searchParams.get('status');
  if (status === 'ok' || status === 'flagged' || status === 'unverified') query.balanceStatus = status;
  const limit = url.searchParams.get('limit');
  if (limit !== null) {
    // `Number('abc')` is NaN, which reached the pg driver as `limit NaN` and surfaced as a 500.
    // Digits-only plus the integer check refuses '', '1e3', '2.5' and '-1' too; the upper bound is
    // visionFeed.ts's own MAX_LIMIT so the route and the feed cannot disagree about a full page.
    const parsed = /^\d+$/.test(limit) ? Number(limit) : NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      sendJson(res, 400, { error: `limit must be an integer from 1 to ${MAX_LIMIT}` });
      return;
    }
    query.limit = parsed;
  }
  const before = url.searchParams.get('before');
  if (before) query.before = before;

  sendJson(res, 200, await listVisionImages(deps.db, userId, query));
}

export async function handleVisionLines(
  res: ServerResponse,
  deps: VisionRouteDeps,
  userId: string,
  imageId: string,
): Promise<void> {
  sendJson(res, 200, { lines: await getVisionLines(deps.db, userId, imageId) });
}

export async function handleVisionThumbnail(
  res: ServerResponse,
  deps: VisionRouteDeps,
  userId: string,
  imageId: string,
): Promise<void> {
  if (!deps.visionStore) {
    sendJson(res, 404, { error: 'image storage is not configured' });
    return;
  }
  // Look up the stored path by id, user-scoped — never accept a path from the request.
  const rows = await deps.db.withUserScope(userId, (session) =>
    session.query<{ image_path: string | null }>(
      'select image_path from vision_images where user_id = $1 and image_id = $2',
      [userId, imageId],
    ),
  );
  const path = rows[0]?.image_path;
  if (!path) {
    sendJson(res, 404, { error: 'image not found' });
    return;
  }
  const { bytes, mimeType } = await deps.visionStore.read(path);
  res.writeHead(200, { 'content-type': mimeType, 'cache-control': 'private, max-age=86400' });
  res.end(bytes);
}
