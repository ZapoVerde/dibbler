/**
 * @file orchestrator/src/io/imageGen/index.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — image provider adapter dispatch
 * @description
 * Given a resolved image connection, returns the one adapter for its kind. This is a straight
 * lookup, never a fallback chain. ComfyUI is registered as a connection family but its graph is
 * deployment-specific and this build has no workflow editor yet, so generation through it fails
 * with a clear message rather than sending an incomplete request.
 *
 * @api-declaration createImageGenProvider(profile) -> { generate(req) => Promise<string> }
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs network-calling adapters)
 *     state_ownership: []
 *     external_io:     [the provider API via the chosen adapter]
 */
import type { ImageConnectionProfile } from '../imageConnections/types.js';
import { generateFalAiImage } from './falAi.js';
import { generateOpenAiImage } from './openaiImages.js';
import { generatePollinationsImage } from './pollinations.js';
import { generateRunwareImage } from './runware.js';
import type { ImageGenRequest } from './types.js';

export interface ImageGenProvider {
  generate(req: ImageGenRequest): Promise<string>;
}

export function createImageGenProvider(profile: ImageConnectionProfile): ImageGenProvider {
  return {
    generate(req) {
      switch (profile.kind) {
        case 'runware': return generateRunwareImage(req);
        case 'fal-ai': return generateFalAiImage(req);
        case 'pollinations': return generatePollinationsImage(req);
        case 'openai-images': return generateOpenAiImage(req);
        case 'comfyui':
          throw new Error('comfyui: this build has no workflow editor, so it cannot submit a generation graph yet');
      }
    },
  };
}
