/**
 * @file frontend/src/api/clientEntities.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — entities, timeline events and the deterministic projector
 * @description
 * The events + entities spine: list/fetch entities, list timeline events with their filters, and
 * run the projector. No projection logic lives here; the server owns the derivation and this
 * module only carries the request and the typed result.
 *
 * @api-declaration
 * listEntities, getEntity, listEvents, projectEvents
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { jsonRequest } from './clientHttp';
import type { EntityDetail, EntityKind, EntitySummary, EventKind, TimelineEvent } from './types';

// --- Events + entities spine (orchestrator/src/server/eventRoutes.ts) ---------
export async function listEntities(
  apiKey: string | null,
  options: { kind?: EntityKind; search?: string; limit?: number } = {},
): Promise<EntitySummary[]> {
  const params = new URLSearchParams();
  if (options.kind) params.set('kind', options.kind);
  if (options.search) params.set('search', options.search);
  if (options.limit) params.set('limit', String(options.limit));
  const query = params.toString();
  const body = await jsonRequest<{ entities: EntitySummary[] }>(
    `/v1/entities${query ? `?${query}` : ''}`,
    apiKey,
  );
  return body.entities;
}

export async function getEntity(apiKey: string | null, entityId: string): Promise<EntityDetail> {
  return jsonRequest<EntityDetail>(`/v1/entities/${encodeURIComponent(entityId)}`, apiKey);
}

export async function listEvents(
  apiKey: string | null,
  options: {
    entityId?: string;
    kind?: EventKind;
    from?: string;
    to?: string;
    limit?: number;
  } = {},
): Promise<TimelineEvent[]> {
  const params = new URLSearchParams();
  if (options.entityId) params.set('entity_id', options.entityId);
  if (options.kind) params.set('kind', options.kind);
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  if (options.limit) params.set('limit', String(options.limit));
  const query = params.toString();
  const body = await jsonRequest<{ events: TimelineEvent[] }>(
    `/v1/events${query ? `?${query}` : ''}`,
    apiKey,
  );
  return body.events;
}

/** Runs the deterministic projector for the caller and returns how many source rows it touched. */
export async function projectEvents(
  apiKey: string | null,
): Promise<{ entities: number; aliases: number; events: number }> {
  return jsonRequest('/v1/events/project', apiKey, { method: 'POST' });
}
