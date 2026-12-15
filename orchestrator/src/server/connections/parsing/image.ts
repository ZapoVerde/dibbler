/**
 * @file orchestrator/src/server/connections/parsing/image.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the image connection request bodies
 * @description
 * Structural validation for the POST/PATCH bodies that create and update an image connection, moved
 * verbatim out of connections/parsing.ts when that file outgrew the §10 budget. These answer "is
 * this the right shape", never "is this a valid provider configuration" — the store owns the
 * semantic rules.
 *
 * IMAGE_KINDS is the closed provider list and IMAGE_PURPOSES the closed purpose list. Create
 * requires name, model, and a known kind; update accepts any subset and lets baseUrl and samplerName
 * be null so an operator can clear them. The numeric sampler fields (width, height, samplingSteps,
 * cfgScale) are checked in one loop, `undefined` meaning "not supplied" in both directions.
 *
 * @api-declaration
 * parseImageConnectionCreate(raw) -> ImageConnectionInit | undefined
 * parseImageConnectionUpdate(raw) -> ImageConnectionPatch | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  ImageConnectionInit,
  ImageConnectionKind,
  ImageConnectionPatch,
  ImageConnectionPurpose,
} from '../../../io/imageConnections/types.js';
import { record } from './common.js';

const IMAGE_KINDS: ReadonlySet<ImageConnectionKind> = new Set([
  'runware',
  'fal-ai',
  'pollinations',
  'comfyui',
  'openai-images',
]);
const IMAGE_PURPOSES: ReadonlySet<ImageConnectionPurpose> = new Set(['background', 'portrait', 'bgrm']);

export function parseImageConnectionCreate(raw: unknown): ImageConnectionInit | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.name !== 'string' || typeof body.model !== 'string') return undefined;
  if (typeof body.kind !== 'string' || !IMAGE_KINDS.has(body.kind as ImageConnectionKind)) return undefined;
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') return undefined;
  if (body.baseUrl !== undefined && body.baseUrl !== null && typeof body.baseUrl !== 'string') return undefined;
  if (body.purpose !== undefined && !IMAGE_PURPOSES.has(body.purpose as ImageConnectionPurpose)) return undefined;
  for (const key of ['width', 'height', 'samplingSteps', 'cfgScale'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'number') return undefined;
  }
  if (body.samplerName !== undefined && typeof body.samplerName !== 'string') return undefined;
  return {
    name: body.name,
    kind: body.kind as ImageConnectionKind,
    model: body.model,
    ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    ...(typeof body.baseUrl === 'string' ? { baseUrl: body.baseUrl } : {}),
    ...(typeof body.width === 'number' ? { width: body.width } : {}),
    ...(typeof body.height === 'number' ? { height: body.height } : {}),
    ...(typeof body.samplingSteps === 'number' ? { samplingSteps: body.samplingSteps } : {}),
    ...(typeof body.cfgScale === 'number' ? { cfgScale: body.cfgScale } : {}),
    ...(typeof body.samplerName === 'string' ? { samplerName: body.samplerName } : {}),
    ...(body.purpose !== undefined ? { purpose: body.purpose as ImageConnectionPurpose } : {}),
  };
}

export function parseImageConnectionUpdate(raw: unknown): ImageConnectionPatch | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  if (body.kind !== undefined && (typeof body.kind !== 'string' || !IMAGE_KINDS.has(body.kind as ImageConnectionKind))) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') return undefined;
  if (body.baseUrl !== undefined && body.baseUrl !== null && typeof body.baseUrl !== 'string') return undefined;
  if (body.purpose !== undefined && !IMAGE_PURPOSES.has(body.purpose as ImageConnectionPurpose)) return undefined;
  for (const key of ['width', 'height', 'samplingSteps', 'cfgScale'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'number') return undefined;
  }
  if (body.samplerName !== undefined && body.samplerName !== null && typeof body.samplerName !== 'string') return undefined;
  return {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.kind === 'string' ? { kind: body.kind as ImageConnectionKind } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
    ...(body.baseUrl !== undefined ? { baseUrl: body.baseUrl as string | null } : {}),
    ...(typeof body.width === 'number' ? { width: body.width } : {}),
    ...(typeof body.height === 'number' ? { height: body.height } : {}),
    ...(typeof body.samplingSteps === 'number' ? { samplingSteps: body.samplingSteps } : {}),
    ...(typeof body.cfgScale === 'number' ? { cfgScale: body.cfgScale } : {}),
    ...(body.samplerName !== undefined ? { samplerName: body.samplerName as string | null } : {}),
    ...(body.purpose !== undefined ? { purpose: body.purpose as ImageConnectionPurpose } : {}),
  };
}
