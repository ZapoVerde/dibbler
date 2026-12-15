/**
 * @file orchestrator/src/tools/entityTools.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — read-only tools over the events + entities spine
 * @description
 * The conversational surface for the same rows the Timeline and entity pages show: list entities,
 * read one entity, list events. They only read; the projector is triggered by the authenticated
 * route or its background loop, never by a tool. Every list goes through the same clampListLimit
 * and payload bounds as the HTTP routes, so a model cannot ask for an unbounded read.
 *
 * @api-declaration
 * createEntityTools() — [list_entities, get_entity, list_events]
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '../orchestrator/toolRegistry.js';
import { getEntityDetail } from '../io/entityDetail.js';
import {
  clampListLimit,
  isEntityKind,
  isEventKind,
  listEntities,
  listEvents,
} from '../io/entities.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function argsRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function createEntityTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: 'list_entities',
        description:
          'List canonical people and organisations the deployment has events for, most recently active first.',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['person', 'organisation'] },
            search: { type: 'string', description: 'Match canonical name or alias.' },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
          },
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        const kind = a.kind === undefined ? null : a.kind;
        if (kind !== null && !isEntityKind(kind)) throw new Error('kind must be person or organisation');
        const search = optionalString(a.search)?.slice(0, 200) ?? null;
        return listEntities(ctx.db, {
          userId: ctx.userId,
          kind,
          search,
          limit: clampListLimit(a.limit),
        });
      },
    },
    {
      definition: {
        name: 'get_entity',
        description:
          'Read one entity: aliases, event counts by kind, up to 100 recent events, and (for an organisation) spend by month.',
        parameters: {
          type: 'object',
          properties: {
            entity_id: { type: 'string', description: 'The entity UUID.' },
          },
          required: ['entity_id'],
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const entityId = optionalString(argsRecord(args).entity_id);
        if (!entityId || !UUID_RE.test(entityId)) throw new Error('entity_id must be a UUID');
        const tzRows = await ctx.db.query<{ value: string }>(
          `select value from orchestrator_settings where key = 'workspace_timezone'`,
        );
        const detail = await getEntityDetail(ctx.db, {
          userId: ctx.userId,
          entityId,
          timezone: tzRows[0]?.value ?? 'UTC',
        });
        if (!detail) throw new Error('entity not found');
        return detail;
      },
    },
    {
      definition: {
        name: 'list_events',
        description: 'List timestamped events, newest first, optionally filtered by entity, kind or range.',
        parameters: {
          type: 'object',
          properties: {
            entity_id: { type: 'string', description: 'Only events about this entity.' },
            kind: { type: 'string', enum: ['email.received', 'calendar.event', 'purchase'] },
            from: { type: 'string', description: 'ISO timestamp lower bound (inclusive).' },
            to: { type: 'string', description: 'ISO timestamp upper bound (inclusive).' },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
          },
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        const entityId = optionalString(a.entity_id);
        if (entityId !== null && !UUID_RE.test(entityId)) throw new Error('entity_id must be a UUID');
        const kind = a.kind === undefined ? null : a.kind;
        if (kind !== null && !isEventKind(kind)) throw new Error('kind is not a known event kind');
        const from = optionalString(a.from);
        const to = optionalString(a.to);
        for (const [label, value] of [['from', from], ['to', to]] as const) {
          if (value !== null && !Number.isFinite(Date.parse(value))) {
            throw new Error(`${label} must be an ISO timestamp`);
          }
        }
        return listEvents(ctx.db, {
          userId: ctx.userId,
          entityId,
          kind,
          from: from ? new Date(from).toISOString() : null,
          to: to ? new Date(to).toISOString() : null,
          limit: clampListLimit(a.limit),
        });
      },
    },
  ];
}
