/**
 * @file orchestrator/src/io/imageGen/openaiImages.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — OpenAI Images adapter
 * @description
 * Calls the OpenAI Images generations endpoint and returns the URL it reports. A b64_json response
 * is turned into a data URI rather than being written to disk, so a caller still receives one
 * self-contained value; the default request asks for a URL.
 *
 * @api-declaration generateOpenAiImage(req) -> Promise<string>
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call via fetch)
 *     state_ownership: []
 *     external_io:     [https://api.openai.com/v1 or the connection's baseUrl]
 */
import { fetchWithRetry } from '../httpRetry.js';
import type { ImageGenRequest } from './types.js';

const DEFAULT_OPENAI_ENDPOINT = 'https://api.openai.com/v1';

export async function generateOpenAiImage(req: ImageGenRequest): Promise<string> {
  if (!req.apiKey) throw new Error('openai-images: no API key configured for this connection');
  const base = (req.baseUrl ?? DEFAULT_OPENAI_ENDPOINT).replace(/\/+$/, '');
  const res = await fetchWithRetry(`${base}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${req.apiKey}` },
    body: JSON.stringify({
      model: req.model,
      prompt: req.prompt,
      n: 1,
      size: `${req.width}x${req.height}`,
      response_format: 'url',
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`openai-images: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
  }
  const payload = (await res.json()) as { data?: { url?: string; b64_json?: string }[] };
  const first = payload.data?.[0];
  if (first?.url) return first.url;
  if (first?.b64_json) return `data:image/png;base64,${first.b64_json}`;
  throw new Error('openai-images: response contained no image url or b64_json');
}
