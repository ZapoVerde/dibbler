/**
 * @file orchestrator/src/server/connections/parsing/grounding.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the grounding connection request bodies
 * @description
 * Structural validation for the POST/PATCH bodies that create and update a grounding connection,
 * moved verbatim out of connections/parsing.ts when that file outgrew the §10 budget. These answer
 * "is this the right shape", never "is this a valid provider configuration" — the store owns the
 * semantic rules.
 *
 * GROUNDING_KINDS is the closed provider list (Gemini grounding, Exa). A grounding connection is
 * only name + kind + model, so create requires all three and update accepts any subset; there are no
 * nullable fields to clear.
 *
 * @api-declaration
 * parseGroundingConnectionCreate(raw) -> GroundingConnectionInit | undefined
 * parseGroundingConnectionUpdate(raw) -> GroundingConnectionPatch | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  GroundingConnectionInit,
  GroundingConnectionKind,
  GroundingConnectionPatch,
} from '../../../io/groundingConnections/types.js';
import { record } from './common.js';

const GROUNDING_KINDS: ReadonlySet<GroundingConnectionKind> = new Set(['gemini-grounding', 'exa']);

export function parseGroundingConnectionCreate(raw: unknown): GroundingConnectionInit | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (typeof body.name !== 'string' || typeof body.model !== 'string') return undefined;
  if (typeof body.kind !== 'string' || !GROUNDING_KINDS.has(body.kind as GroundingConnectionKind)) return undefined;
  return {
    name: body.name,
    kind: body.kind as GroundingConnectionKind,
    model: body.model,
  };
}

export function parseGroundingConnectionUpdate(raw: unknown): GroundingConnectionPatch | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  if (body.kind !== undefined && (typeof body.kind !== 'string' || !GROUNDING_KINDS.has(body.kind as GroundingConnectionKind))) return undefined;
  if (body.model !== undefined && typeof body.model !== 'string') return undefined;
  return {
    ...(typeof body.name === 'string' ? { name: body.name } : {}),
    ...(typeof body.kind === 'string' ? { kind: body.kind as GroundingConnectionKind } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
  };
}
