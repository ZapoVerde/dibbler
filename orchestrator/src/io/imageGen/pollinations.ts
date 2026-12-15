/**
 * @file orchestrator/src/io/imageGen/pollinations.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — Pollinations URL adapter
 * @description
 * Pollinations has no submit/poll cycle: the requested URL *is* the render request. It is not
 * keyless in 2026 — the connection's token rides as the `token` query parameter. The adapter
 * performs no network call; the caller fetches the returned URL.
 *
 * @api-declaration generatePollinationsImage(req) -> Promise<string>
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a URL; no network call)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ImageGenRequest } from './types.js';

const DEFAULT_POLLINATIONS_ENDPOINT = 'https://image.pollinations.ai/prompt';

export async function generatePollinationsImage(req: ImageGenRequest): Promise<string> {
  if (!req.apiKey) throw new Error('pollinations: no API key configured for this connection');
  const base = (req.baseUrl ?? DEFAULT_POLLINATIONS_ENDPOINT).replace(/\/+$/, '');
  const params = new URLSearchParams({
    model: req.model,
    width: String(req.width),
    height: String(req.height),
    token: req.apiKey,
    nologo: 'true',
  });
  if (req.negativePrompt) params.set('negative', req.negativePrompt);
  if (req.seed !== null) params.set('seed', String(req.seed));
  return `${base}/${encodeURIComponent(req.prompt)}?${params.toString()}`;
}
