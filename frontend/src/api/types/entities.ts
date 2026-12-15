/**
 * @file frontend/src/api/types/entities.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written entity and event-spine response shapes
 * @description
 * The wire shapes for GET /v1/entities and /v1/events: the entity and event vocabularies, an
 * entity summary with its aliases, timeline rows, per-kind counts, monthly spend and the
 * detail bundle. This is the read surface that joins email, calendar and purchases, so the
 * payload is deliberately loose (`Record<string, unknown>`) where the source payload varies.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * EntityKind, EventKind — the closed entity and event vocabularies
 * EntitySummary, EntityAlias — an entity row and one of its aliases
 * TimelineEvent, EventKindCount, SpendMonth — an event row, a count by kind, a spend month
 * EntityDetail — one entity with aliases, counts, events and spend
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// --- Events + entities spine (GET /v1/entities, /v1/events) -------------------
export type EntityKind = 'person' | 'organisation';
export type EventKind = 'email.received' | 'calendar.event' | 'purchase';

export interface EntitySummary {
  entityId: string;
  kind: EntityKind;
  canonicalName: string;
  sortName: string | null;
  eventCount: number;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntityAlias {
  aliasId: string;
  aliasKind: 'email' | 'merchant_name' | 'name';
  aliasValue: string;
  source: string;
  sourceId: string | null;
  createdAt: string;
}

export interface TimelineEvent {
  eventId: string;
  kind: EventKind;
  occurredAt: string;
  subjectEntityId: string | null;
  source: string;
  sourceId: string;
  title: string;
  summary: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface EventKindCount {
  kind: EventKind;
  count: number;
}

export interface SpendMonth {
  month: string;
  currency: string;
  total: number;
  count: number;
}

export interface EntityDetail {
  entity: EntitySummary;
  aliases: EntityAlias[];
  eventCounts: EventKindCount[];
  events: TimelineEvent[];
  spendByMonth: SpendMonth[];
}
