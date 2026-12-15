/**
 * @file orchestrator/src/io/imageGen/types.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — shared image-generation request shape
 * @description
 * The one request every provider adapter accepts. width/height are the connection's own explicit
 * output pixels; every adapter speaks pixels, never an aspect-ratio string. The adapter returns a
 * remote image URL — no bytes pass through this process.
 *
 * @api-declaration ImageGenRequest.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
export interface ImageGenRequest {
  prompt: string;
  negativePrompt: string;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
  width: number;
  height: number;
  seed: number | null;
  steps: number;
  cfgScale: number;
  samplerName: string | null;
}
