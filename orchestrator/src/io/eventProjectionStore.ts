/**
 * @file orchestrator/src/io/eventProjectionStore.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — entity/alias/event upsert primitives for the projector
 * @description
 * The narrow write surface shared by every source projector: an exact-alias lookup that creates an
 * entity on a miss, and an idempotent event upsert keyed on (user_id, source, source_id). The
 * caller holds a per-user advisory lock, so the only concurrency guard these helpers need beyond
 * the table constraints is the alias insert's ON CONFLICT fallback.
 *
 * @api-declaration
 * boundPayloadText(value, max?) — clamp a payload string before it is stored
 * tableExists(session, name) — whether an optional source table is present on this deployment
 * resolveByAlias(session, userId, input) — entity_id for an exact alias, creating it if absent
 * upsertEvent(session, userId, event) — insert or update one projected event
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from './postgres.js';

export interface ProjectionCounts {
  /** Source rows that resolved to an entity (created or already known). */
  entities: number;
  /** Source rows that resolved through an alias lookup. */
  aliases: number;
  /** Source rows upserted as events. */
  events: number;
}

export const ZERO_COUNTS: ProjectionCounts = { entities: 0, aliases: 0, events: 0 };

const MAX_PAYLOAD_TEXT = 1_000;

export function boundPayloadText(value: string | null | undefined, max = MAX_PAYLOAD_TEXT): string | null {
  if (typeof value !== 'string') return null;
  return value.length > max ? value.slice(0, max) : value;
}

export async function tableExists(session: DbSession, name: string): Promise<boolean> {
  const rows = await session.query<{ name: string | null }>('select to_regclass($1) as name', [name]);
  return Boolean(rows[0]?.name);
}

interface EntityResolution {
  entityId: string;
  createdEntity: boolean;
  createdAlias: boolean;
}

/**
 * Exact alias hit, or create the entity and its first alias. The caller holds the per-user
 * advisory lock, so the insert cannot race another projection for the same user; the alias table's
 * unique constraint is still the final guard.
 *
 * **This early return is also the manual-correction contract.** A member's alias
 * (io/entityWrite.ts, `source = 'manual'`) is an ordinary row in the same table, so an email a
 * member attached to a named entity resolves here before any creation, and the entity keeps the
 * canonical name the member gave it — this function never updates a name it finds. That is what
 * makes a correction survive the next five-minute projection. A projector therefore still emits
 * only the two kinds its source rows can produce (an address, a merchant string); `name` is not a
 * key a projection ever resolves on.
 */
export async function resolveByAlias(
  session: DbSession,
  userId: string,
  input: {
    kind: 'person' | 'organisation';
    canonicalName: string;
    aliasKind: 'email' | 'merchant_name';
    aliasValue: string;
    source: string;
    sourceId: string | null;
    /** Let this source correct an existing entity's `kind` when the entity has no manual alias.
     *  Only the email projector asks: a role account discovered to be a robot should stop being a
     *  person, and without this an entity born as `person` on 2026-11-05 stays one forever because
     *  the early return below never touches an existing row. Sources do not set this, so two
     *  projectors can never fight over the label; a member's manual alias always wins. */
    refineKindWhenUnclaimed?: boolean;
  },
): Promise<EntityResolution> {
  const existing = await session.query<{ entity_id: string; kind: string }>(
    `select a.entity_id, e.kind
       from entity_aliases a
       join entities e on e.entity_id = a.entity_id and e.user_id = a.user_id
      where a.user_id = $1 and a.alias_kind = $2 and a.alias_value = $3`,
    [userId, input.aliasKind, input.aliasValue],
  );
  if (existing[0]) {
    if (input.refineKindWhenUnclaimed && existing[0].kind !== input.kind) {
      // No `updated_at` bump: that column is the one signal a projection is not allowed to touch
      // (it is how the email projector tells a member-renamed entity from a purely derived one),
      // so relabelling must not make an entity look hand-edited.
      await session.query(
        `update entities e
            set kind = $3
          where e.user_id = $1
            and e.entity_id = $2
            and not exists (
              select 1 from entity_aliases m
               where m.entity_id = e.entity_id and m.source = 'manual'
            )`,
        [userId, existing[0].entity_id, input.kind],
      );
    }
    return { entityId: existing[0].entity_id, createdEntity: false, createdAlias: false };
  }

  const entityRows = await session.query<{ entity_id: string }>(
    `insert into entities (user_id, kind, canonical_name, sort_name)
     values ($1, $2, $3, $3)
     returning entity_id`,
    [userId, input.kind, input.canonicalName],
  );
  const entityId = entityRows[0]!.entity_id;

  const aliasRows = await session.query<{ alias_id: string }>(
    `insert into entity_aliases
       (user_id, entity_id, alias_kind, alias_value, source, source_id)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (user_id, alias_kind, alias_value) do nothing
     returning alias_id`,
    [userId, entityId, input.aliasKind, input.aliasValue, input.source, input.sourceId],
  );

  // A conflicting alias means another projection won the race. Re-read the owner so both callers
  // agree; the just-created entity is harmless (no alias points at it) and a re-run never repeats
  // this branch because the first alias is what later lookups find.
  if (aliasRows.length === 0) {
    const winner = await session.query<{ entity_id: string }>(
      `select entity_id from entity_aliases
       where user_id = $1 and alias_kind = $2 and alias_value = $3`,
      [userId, input.aliasKind, input.aliasValue],
    );
    return { entityId: winner[0]!.entity_id, createdEntity: true, createdAlias: false };
  }
  return { entityId, createdEntity: true, createdAlias: true };
}

export async function upsertEvent(
  session: DbSession,
  userId: string,
  event: {
    kind: 'email.received' | 'calendar.event' | 'purchase';
    occurredAt: string;
    subjectEntityId: string | null;
    source: string;
    sourceId: string;
    title: string;
    summary?: string | null;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await session.query(
    `insert into events
       (user_id, kind, occurred_at, subject_entity_id, source, source_id, title, summary, payload)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     on conflict (user_id, source, source_id) do update set
       kind = excluded.kind,
       occurred_at = excluded.occurred_at,
       subject_entity_id = excluded.subject_entity_id,
       title = excluded.title,
       summary = excluded.summary,
       payload = excluded.payload`,
    [
      userId,
      event.kind,
      event.occurredAt,
      event.subjectEntityId,
      event.source,
      event.sourceId,
      event.title,
      event.summary ?? null,
      JSON.stringify(event.payload),
    ],
  );
}
