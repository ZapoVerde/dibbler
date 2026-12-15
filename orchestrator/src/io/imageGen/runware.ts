/**
 * @file orchestrator/src/io/imageGen/runware.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — Runware image adapter
 * @description
 * POSTs one imageInference task to Runware's REST API and returns the CDN imageURL. Only URL
 * output is requested; no image bytes pass through this process.
 *
 * @api-declaration generateRunwareImage(req) -> Promise<string>
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call via fetch)
 *     state_ownership: []
 *     external_io:     [https://api.runware.ai/v1]
 */
import { randomUUID } from 'node:crypto';
import { fetchWithRetry } from '../httpRetry.js';
import type { ImageGenRequest } from './types.js';

export const RUNWARE_API_ENDPOINT = 'https://api.runware.ai/v1';

export async function generateRunwareImage(req: ImageGenRequest): Promise<string> {
  if (!req.apiKey) throw new Error('runware: no API key configured for this connection');
  const taskUUID = randomUUID();
  const task: Record<string, unknown> = {
    taskType: 'imageInference',
    taskUUID,
    positivePrompt: req.prompt,
    model: req.model,
    width: req.width,
    height: req.height,
    numberResults: 1,
    outputType: ['URL'],
    outputFormat: 'JPG',
    checkNSFW: false,
  };
  if (req.negativePrompt.trim()) task.negativePrompt = req.negativePrompt.trim();
  if (req.seed !== null) task.seed = req.seed;
  if (req.steps > 0) task.steps = req.steps;
  if (req.cfgScale > 0) task.CFGScale = req.cfgScale;
  if (req.samplerName) task.scheduler = req.samplerName;

  const res = await fetchWithRetry(RUNWARE_API_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${req.apiKey}` },
    body: JSON.stringify([task]),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`runware: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
  }
  const parsed = (await res.json()) as {
    data?: { taskUUID?: string; errorCode?: string; message?: string; imageURL?: string }[];
  };
  const row = (parsed.data ?? []).find((entry) => entry.taskUUID === taskUUID) ?? parsed.data?.[0];
  if (row?.errorCode) throw new Error(`runware: ${row.errorCode}${row.message ? ` — ${row.message}` : ''}`);
  if (!row?.imageURL) throw new Error('runware: response contained no imageURL');
  return row.imageURL;
}
