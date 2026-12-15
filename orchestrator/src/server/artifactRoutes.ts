/**
 * @file orchestrator/src/server/artifactRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — serve one stored Python-sandbox artifact
 * @description
 * GET /v1/artifacts/:id. The bytes are model-authored and immutable once written, so the response
 * is privately cacheable — but `CSP: sandbox` is load-bearing, not decoration: an artifact can be
 * an SVG (which may contain <script>), and served inline from this app's own origin it would
 * otherwise execute with the app's origin. The sandbox CSP puts the response in an opaque origin,
 * so its script cannot read the page, the API key, or anything else. It does not affect
 * `<img src=blob:…>` rendering, which is how the frontend actually displays one.
 *
 * `deps.artifacts` is optional so a deployment (or verification fixture) without the analysis
 * feature answers 404 rather than dereferencing an absent store.
 *
 * @api-declaration
 * handleArtifactGet(res, deps, userId, artifactId) — GET /v1/artifacts/:id
 *
 * @contract
 *   assertions:
 *     purity:          impure (artifact store read, HTTP response)
 *     state_ownership: []
 *     external_io:     [Postgres (via deps.artifacts)]
 */

import type { ServerResponse } from 'node:http';
import type { ArtifactStore } from '../io/analysis/artifactStore.js';
import { sendJson } from './httpUtils.js';

export interface ArtifactRouteDeps {
  /** Python-sandbox artifacts. Optional so an existing caller can construct the server without
   *  the analysis feature; the route then answers 404 rather than dereferencing an absent store. */
  artifacts?: ArtifactStore;
}

export async function handleArtifactGet(
  res: ServerResponse,
  deps: ArtifactRouteDeps,
  userId: string,
  artifactId: string,
): Promise<void> {
  if (!deps.artifacts) {
    sendJson(res, 404, { error: 'artifact storage is not configured' });
    return;
  }
  const artifact = await deps.artifacts.get(userId, artifactId);
  if (!artifact) {
    sendJson(res, 404, { error: 'artifact not found' });
    return;
  }
  // User-scoped read, but artifacts are derived outputs and immutable once written — a private
  // browser cache is safe and saves a round trip when a report is reopened.
  //
  // `CSP: sandbox` is load-bearing, not decoration: the bytes here are model-authored, and an
  // artifact can be an SVG (which may contain <script>). Served inline from this app's own origin,
  // opening the URL directly would otherwise execute that script with the app's origin. A sandbox
  // CSP puts the response in an opaque origin, so its script cannot read the page, the API key, or
  // anything else. It does not affect `<img src=blob:…>` rendering, which is how the frontend
  // actually displays one.
  res.writeHead(200, {
    'content-type': artifact.mimeType,
    'content-length': artifact.bytes.length,
    'content-disposition': `inline; filename="${artifact.filename}"`,
    'cache-control': 'private, max-age=86400',
    'content-security-policy': 'sandbox',
    'x-content-type-options': 'nosniff',
  });
  res.end(artifact.bytes);
}
