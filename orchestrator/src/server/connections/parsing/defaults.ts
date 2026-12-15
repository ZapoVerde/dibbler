/**
 * @file orchestrator/src/server/connections/parsing/defaults.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the settings-default request bodies
 * @description
 * Structural validation for the POST bodies that set the instance-wide settings defaults, moved
 * verbatim out of connections/parsing.ts when that file outgrew the §10 budget. These answer "is
 * this the right shape", never "does the model exist" — the store owns the semantic rules.
 *
 * parseVisionSettings accepts a model, a nullable fallback model, and a prompt. parseDecisionDefault
 * is the narrowest of the four: a single modelId string. parseChatDefault carries the chat model,
 * whether it supports vision, and both nullable fallback ids, and still accepts the old `{ value }`
 * shape for one release so an already-open Settings tab keeps working. parseMemoryDefault is the
 * mode switch: `explicit` requires a connectionId, `application-default` requires its absence.
 *
 * @api-declaration
 * parseVisionSettings(raw) -> { modelId?, fallbackModelId?, prompt? } | undefined
 * parseDecisionDefault(raw) -> string | undefined
 * parseChatDefault(raw) -> { connectionId?, model?, supportsVision?, fallbackConnectionId?,
 *   fallbackGroundingConnectionId? } | undefined
 * parseMemoryDefault(raw) -> { mode, connectionId? } | undefined
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { record } from './common.js';

export function parseVisionSettings(raw: unknown): { modelId?: string; fallbackModelId?: string | null; prompt?: string } | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.modelId !== undefined && (typeof body.modelId !== 'string' || body.modelId === '')) return undefined;
  if (body.fallbackModelId !== undefined && body.fallbackModelId !== null && (typeof body.fallbackModelId !== 'string' || body.fallbackModelId === '')) return undefined;
  if (body.prompt !== undefined && typeof body.prompt !== 'string') return undefined;
  return {
    ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
    ...(body.fallbackModelId !== undefined ? { fallbackModelId: body.fallbackModelId as string | null } : {}),
    ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}),
  };
}

export function parseDecisionDefault(raw: unknown): string | undefined {
  const body = record(raw);
  if (!body) return undefined;
  return typeof body.modelId === 'string' ? body.modelId : undefined;
}

export function parseChatDefault(raw: unknown): {
  connectionId?: string;
  model?: string;
  supportsVision?: boolean;
  fallbackConnectionId?: string | null;
  fallbackGroundingConnectionId?: string | null;
} | undefined {
  const body = record(raw);
  if (!body) return undefined;
  // Accept the old { value } shape for one release so an already-open Settings tab still works.
  const connectionId = typeof body.connectionId === 'string' ? body.connectionId : typeof body.value === 'string' ? body.value : undefined;
  if (body.model !== undefined && (typeof body.model !== 'string' || body.model === '')) return undefined;
  if (body.supportsVision !== undefined && typeof body.supportsVision !== 'boolean') return undefined;
  const nullableId = (value: unknown): string | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    return typeof value === 'string' ? value : undefined;
  };
  const fallbackConnectionId = nullableId(body.fallbackConnectionId);
  const fallbackGroundingConnectionId = nullableId(body.fallbackGroundingConnectionId);
  if (body.fallbackConnectionId !== undefined && fallbackConnectionId === undefined) return undefined;
  if (body.fallbackGroundingConnectionId !== undefined && fallbackGroundingConnectionId === undefined) return undefined;
  if (!connectionId && fallbackConnectionId === undefined && fallbackGroundingConnectionId === undefined) return undefined;
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(typeof body.supportsVision === 'boolean' ? { supportsVision: body.supportsVision } : {}),
    ...(fallbackConnectionId !== undefined ? { fallbackConnectionId } : {}),
    ...(fallbackGroundingConnectionId !== undefined ? { fallbackGroundingConnectionId } : {}),
  };
}

export function parseMemoryDefault(raw: unknown): { mode: 'application-default' | 'explicit'; connectionId?: string } | undefined {
  const body = record(raw);
  if (!body) return undefined;
  if (body.mode !== 'application-default' && body.mode !== 'explicit') return undefined;
  if (body.mode === 'explicit' && (typeof body.connectionId !== 'string' || body.connectionId === '')) return undefined;
  if (body.mode === 'application-default' && body.connectionId !== undefined && body.connectionId !== null && body.connectionId !== '') return undefined;
  return {
    mode: body.mode,
    ...(typeof body.connectionId === 'string' ? { connectionId: body.connectionId } : {}),
  };
}
