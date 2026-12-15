/**
 * @file orchestrator/src/tools/generateImageTool.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — the generate_image tool
 * @description
 * Turns a chat tool call into one image-generation request against the active named connection
 * for the requested purpose (default background). The connection supplies the provider, model,
 * key, endpoint, and default dimensions; the call may override dimensions and seed but never the
 * credential. A missing active connection fails with a configuration message rather than picking
 * an arbitrary row.
 *
 * @api-declaration createGenerateImageTool(imageConnections) -> RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads the registry, calls a provider)
 *     state_ownership: []
 *     external_io:     [Postgres via the registry, the image provider API]
 */
import type { ImageConnectionStore, ImageConnectionPurpose } from '../io/imageConnections/types.js';
import { createImageGenProvider } from '../io/imageGen/index.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';

const PURPOSES = new Set<ImageConnectionPurpose>(['background', 'portrait', 'bgrm']);

function positiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

function optionalSeed(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

export function createGenerateImageTool(imageConnections: ImageConnectionStore): RegisteredTool {
  return {
    definition: {
      name: 'generate_image',
      description:
        'Generate one image from a text prompt through the deployment\'s active image-generation connection. '
        + 'Only call this when the user explicitly asks you to create an image. '
        + 'Use purpose "background" for scenery, "portrait" for character renders, or "bgrm" for background removal.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What the image should show.' },
          negativePrompt: { type: 'string', description: 'What to avoid, if the provider supports it.' },
          purpose: { type: 'string', enum: ['background', 'portrait', 'bgrm'], description: 'Which active connection to use. Defaults to background.' },
          width: { type: 'integer', minimum: 64, maximum: 4096 },
          height: { type: 'integer', minimum: 64, maximum: 4096 },
          seed: { type: 'integer', minimum: 0 },
        },
        required: ['prompt'],
      },
    },
    async handler(args) {
      if (typeof args !== 'object' || args === null) throw new Error('generate_image expects an object');
      const body = args as Record<string, unknown>;
      if (typeof body.prompt !== 'string' || body.prompt.trim() === '') {
        throw new Error('generate_image requires a non-empty prompt');
      }
      const purpose = typeof body.purpose === 'string' && PURPOSES.has(body.purpose as ImageConnectionPurpose)
        ? body.purpose as ImageConnectionPurpose
        : 'background';
      const profile = await imageConnections.resolveActive(purpose);
      if (!profile) {
        throw new Error(`no active image connection is configured for purpose "${purpose}" — set one in Settings → Connections`);
      }
      const imageUrl = await createImageGenProvider(profile).generate({
        prompt: body.prompt.trim(),
        negativePrompt: typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
        model: profile.model,
        apiKey: profile.apiKey,
        baseUrl: profile.baseUrl,
        width: positiveInt(body.width, profile.width, 4096),
        height: positiveInt(body.height, profile.height, 4096),
        seed: optionalSeed(body.seed),
        steps: profile.samplingSteps,
        cfgScale: profile.cfgScale,
        samplerName: profile.samplerName,
      });
      return { imageUrl, provider: profile.kind, model: profile.model, purpose };
    },
  };
}
