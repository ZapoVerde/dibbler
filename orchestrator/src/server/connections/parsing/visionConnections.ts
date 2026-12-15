/**
 * @file orchestrator/src/server/connections/parsing/visionConnections.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — the vision-connection request bodies
 * @description
 * Structural validation for the POST/PATCH bodies that create and update a vision connection,
 * matching the sibling grounding parser. A vision row is name + kind + model and nothing else — no
 * key, no endpoint, no purpose — so create requires all three and update accepts any subset. These
 * answer "is this the right shape", never "is this a valid provider configuration"; the store owns
 * the semantic rules.
 *
 * @api-declaration
 * parseVisionConnectionCreate(raw) -> VisionConnectionInit | undefined
 * parseVisionConnectionUpdate(raw) -> VisionConnectionPatch | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  VisionConnectionInit,
  VisionConnectionKind,
  VisionConnectionPatch,
} from '../../../io/visionConnections/types.js';
import { isVisionConnectionKind } from '../../../io/visionConnections/policy.js';
import { record } from './common.js';

export function parseVisionConnectionCreate(raw: unknown): VisionConnectionInit | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.name !== 'string' || typeof body.model !== 'string') return undefined;
  if (!isVisionConnectionKind(body.kind)) return undefined;
  return {
    name: body.name,
    kind: body.kind as VisionConnectionKind,
    model: body.model,
  };
}

export function parseVisionConnectionUpdate(raw: unknown): VisionConnectionPatch | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  if (body.kind !== undefined && !isVisionConnectionKind(body.kind)) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  return {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(body.kind !== undefined ? { kind: body.kind as VisionConnectionKind } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
  };
}
