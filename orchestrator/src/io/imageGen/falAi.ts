/**
 * @file orchestrator/src/io/imageGen/falAi.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — fal.ai image adapter
 * @description
 * Submits a generation job to a fal.ai model endpoint, polls its queue until completion, and
 * returns the fal.media CDN URL. The poll is bounded; a queue job can legitimately take tens of
 * seconds under load.
 *
 * @api-declaration generateFalAiImage(req) -> Promise<string>
 *
 * @contract
 *   assertions:
 *     purity:          impure (network calls via fetch)
 *     state_ownership: []
 *     external_io:     [https://queue.fal.run or the connection's baseUrl]
 */
import { fetchWithRetry } from '../httpRetry.js';
import type { ImageGenRequest } from './types.js';

const DEFAULT_FAL_ENDPOINT = 'https://queue.fal.run';

export async function generateFalAiImage(req: ImageGenRequest): Promise<string> {
  if (!req.apiKey) throw new Error('fal-ai: no API key configured for this connection');
  const base = (req.baseUrl ?? DEFAULT_FAL_ENDPOINT).replace(/\/+$/, '');
  const modelPath = req.model.startsWith('/') ? req.model : `/${req.model}`;
  const headers = { authorization: `Key ${req.apiKey}`, 'content-type': 'application/json' };

  const submit = await fetchWithRetry(`${base}${modelPath}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt: req.prompt,
      ...(req.negativePrompt ? { negative_prompt: req.negativePrompt } : {}),
      num_inference_steps: req.steps,
      guidance_scale: req.cfgScale,
      image_size: { width: req.width, height: req.height },
      ...(req.seed !== null ? { seed: req.seed } : {}),
      ...(req.samplerName ? { sampler_name: req.samplerName } : {}),
    }),
  });
  if (!submit.ok) {
    const detail = await submit.text().catch(() => '');
    throw new Error(`fal-ai: submit HTTP ${submit.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
  }
  const submitted = (await submit.json()) as { request_id?: string };
  if (!submitted.request_id) throw new Error('fal-ai: submit response contained no request_id');

  const deadline = Date.now() + 120_000;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (Date.now() > deadline) throw new Error('fal-ai: timed out waiting for the generation job');
    const statusRes = await fetchWithRetry(`${base}${modelPath}/requests/${submitted.request_id}/status`, { headers });
    if (!statusRes.ok) {
      const detail = await statusRes.text().catch(() => '');
      throw new Error(`fal-ai: status HTTP ${statusRes.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
    }
    const status = (await statusRes.json()) as { status?: string };
    if (status.status === 'COMPLETED') break;
    if (status.status === 'IN_QUEUE' || status.status === 'IN_PROGRESS') continue;
    throw new Error(`fal-ai: unexpected job status ${String(status.status)}`);
  }

  const resultRes = await fetchWithRetry(`${base}${modelPath}/requests/${submitted.request_id}`, { headers });
  if (!resultRes.ok) {
    const detail = await resultRes.text().catch(() => '');
    throw new Error(`fal-ai: result HTTP ${resultRes.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
  }
  const result = (await resultRes.json()) as { images?: { url?: string }[] };
  const url = result.images?.[0]?.url;
  if (!url) throw new Error('fal-ai: result contained no image url');
  return url;
}
