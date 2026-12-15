/**
 * @file orchestrator/src/io/entityWrite.ts
 * @stamp 2026-11-16
 * @architectural-role IO Wrapper — the write half of the events + entities spine
 * @description
 * Before this, the spine was write-only from the projectors' side: `resolveByAlias`
 * (eventProjectionStore.ts) was the only code in the repo that ever created an entity, so a member
 * could not add the person who never emails, correct a sender whose display name was missing the
 * first time it was seen, or fold the two rows one merchant's spelling variants produced. This
 * module is the correction path: create, alias, rename and merge, all inside the caller's
 * user-scoped transaction.
 *
 * **A manual alias is the same kind of row as a projected one, not a parallel mechanism.** It lives
 * in `entity_aliases` with `source = 'manual'`, which is what makes these corrections survive a
 * projection instead of being re-derived away: `resolveByAlias` looks the key up before it creates
 * anything and never overwrites a canonical name it finds, so an alias a member attached is
 * authoritative by construction. There is deliberately no "manual" flag on `entities` — a boolean
 * that changed resolution behaviour would be a second rule to keep in sync with the first.
 *
 * Nothing here mints an identity of its own. Every alias value goes through
 * `normalizeEntityAlias` (util/entityIdentity.ts), the same rule the projectors use, so a member
 * typing "The  Plumber" and a source emitting "the plumber" reach the same key.
 *
 * **Merge moves, it does not copy.** The alias unique key is `(user_id, alias_kind, alias_value)`,
 * so re-pointing a source entity's aliases at the target can never collide; events are re-pointed in
 * the same transaction, and the emptied entity is deleted. That is the whole merge, and it is why
 * merge is safe to run twice — the second call finds nothing to move.
 *
 * Bounds are enforced here, per docs/conventions.md: names are trimmed and capped, and a merge of an
 * entity onto itself is refused rather than silently no-opping.
 *
 * @api-declaration
 * createEntity(session, userId, input) — a new entity plus its first name alias; throws EntityConflict
 *   when any supplied alias key already belongs to another entity
 * attachAlias(session, userId, input) — attach one normalised key to an existing entity
 * renameEntity(session, userId, input) — set canonical_name and touch updated_at
 * mergeEntities(session, userId, input) — move aliases and events onto the target, delete the source
 * EntityConflict — the error type, carrying the other entity's id and name so a caller can suggest
 *   merge_entities rather than fail opaquely
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from './postgres.js';
import { normalizeEntityAlias, type AliasKind } from '../util/entityIdentity.js';
import type { EntityKind } from './entities.js';

const MAX_NAME_CHARS = 200;
const MAX_ALIAS_CHARS = 320;
const MAX_ALIASES_PER_CREATE = 10;

export interface AliasInput {
  kind: AliasKind;
  value: string;
}

export interface CreatedEntity {
  entityId: string;
  kind: EntityKind;
  canonicalName: string;
  aliases: Array<{ kind: AliasKind; value: string }>;
}

/** The one failure worth distinguishing: the key is real but another entity owns it. Carrying the
 *  owner is what lets the tool answer "that is already Woolworths — merge them instead?" rather
 *  than a bare uniqueness violation. */
export class EntityConflict extends Error {
  constructor(
    readonly aliasKind: AliasKind,
    readonly aliasValue: string,
    readonly entityId: string,
    readonly canonicalName: string,
  ) {
    super(
      `the ${aliasKind} "${aliasValue}" already belongs to "${canonicalName}" (${entityId}); ` +
        'use merge_entities if they are the same party',
    );
    this.name = 'EntityConflict';
  }
}

export function cleanEntityName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_CHARS);
}

/** The alias key for one input, or a thrown error naming the kind when the value cannot form one —
 *  an address without an @ is the case this exists for, since silently dropping it would create an
 *  entity that looks aliased and is not. */
export function aliasKeyOrThrow(input: AliasInput): string {
  const key = normalizeEntityAlias(input.kind, input.value);
  if (!key) {
    throw new Error(
      `"${String(input.value).slice(0, 60)}" is not a usable ${input.kind} alias` +
        (input.kind === 'email' ? ' (it needs a single address with an @)' : ' (it needs some text)'),
    );
  }
  return key.slice(0, MAX_ALIAS_CHARS);
}

interface AliasOwnerRow {
  entity_id: string;
  canonical_name: string;
}

async function findAliasOwner(
  session: DbSession,
  userId: string,
  aliasKind: AliasKind,
  aliasValue: string,
): Promise<AliasOwnerRow | undefined> {
  const rows = await session.query<AliasOwnerRow>(
    `select a.entity_id, e.canonical_name
       from entity_aliases a
       join entities e on e.entity_id = a.entity_id and e.user_id = a.user_id
      where a.user_id = $1 and a.alias_kind = $2 and a.alias_value = $3`,
    [userId, aliasKind, aliasValue],
  );
  return rows[0];
}

async function insertAlias(
  session: DbSession,
  userId: string,
  entityId: string,
  aliasKind: AliasKind,
  aliasValue: string,
): Promise<void> {
  await session.query(
    `insert into entity_aliases (user_id, entity_id, alias_kind, alias_value, source, source_id)
     values ($1, $2, $3, $4, 'manual', null)
     on conflict (user_id, alias_kind, alias_value) do nothing`,
    [userId, entityId, aliasKind, aliasValue],
  );
}

/**
 * Create an entity and its keys in one transaction.
 *
 * The canonical name is always stored as a `name` alias, even when the caller supplied other name
 * aliases. That is not decoration: an entity whose only key is "plumbing co" cannot be found by
 * anyone typing "The Plumber", and an entity with no alias at all can never be resolved again by any
 * projector or by `attachAlias`'s duplicate check — exactly the orphan case 0144's definition rules
 * out. Keeping "reachable through some alias" true from birth is worth one extra row.
 */
export async function createEntity(
  session: DbSession,
  userId: string,
  input: { kind: EntityKind; canonicalName: string; aliases?: AliasInput[] },
): Promise<CreatedEntity> {
  const canonicalName = cleanEntityName(input.canonicalName);
  if (!canonicalName) throw new Error('an entity needs a non-empty name');

  const aliases: Array<{ kind: AliasKind; value: string }> = [];
  for (const alias of (input.aliases ?? []).slice(0, MAX_ALIASES_PER_CREATE)) {
    aliases.push({ kind: alias.kind, value: aliasKeyOrThrow(alias) });
  }
  aliases.push({ kind: 'name', value: aliasKeyOrThrow({ kind: 'name', value: canonicalName }) });

  // Every key is checked before anything is inserted, so a conflict leaves no half-made entity.
  // Two of the caller's own keys that normalise to the same value are one alias, not a conflict.
  const seen = new Set<string>();
  for (const alias of aliases) {
    const key = `${alias.kind}:${alias.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const owner = await findAliasOwner(session, userId, alias.kind, alias.value);
    if (owner) throw new EntityConflict(alias.kind, alias.value, owner.entity_id, owner.canonical_name);
  }

  const [row] = await session.query<{ entity_id: string }>(
    `insert into entities (user_id, kind, canonical_name, sort_name)
     values ($1, $2, $3, $3)
     returning entity_id`,
    [userId, input.kind, canonicalName],
  );
  const entityId = row!.entity_id;

  for (const alias of aliases) {
    await insertAlias(session, userId, entityId, alias.kind, alias.value);
  }

  return { entityId, kind: input.kind, canonicalName, aliases };
}

/** Attach one key to an existing entity. Re-attaching a key the entity already owns is a no-op
 *  rather than an error: the caller asked for a state that is already true. */
export async function attachAlias(
  session: DbSession,
  userId: string,
  input: { entityId: string; kind: AliasKind; value: string },
): Promise<{ entityId: string; canonicalName: string; aliasKind: AliasKind; aliasValue: string; alreadyOwned: boolean }> {
  const aliasValue = aliasKeyOrThrow({ kind: input.kind, value: input.value });

  const [entity] = await session.query<{ canonical_name: string }>(
    `select canonical_name from entities where user_id = $1 and entity_id = $2`,
    [userId, input.entityId],
  );
  if (!entity) throw new Error(`no entity ${input.entityId}`);

  const owner = await findAliasOwner(session, userId, input.kind, aliasValue);
  if (owner && owner.entity_id !== input.entityId) {
    throw new EntityConflict(input.kind, aliasValue, owner.entity_id, owner.canonical_name);
  }

  if (owner) {
    return {
      entityId: input.entityId,
      canonicalName: entity.canonical_name,
      aliasKind: input.kind,
      aliasValue,
      alreadyOwned: true,
    };
  }

  await insertAlias(session, userId, input.entityId, input.kind, aliasValue);
  return {
    entityId: input.entityId,
    canonicalName: entity.canonical_name,
    aliasKind: input.kind,
    aliasValue,
    alreadyOwned: false,
  };
}

/** Rename an entity. `updated_at` moves here and nowhere else in the repo — the projectors never
 *  touch an existing entity, so before this column it was frozen at creation time. */
export async function renameEntity(
  session: DbSession,
  userId: string,
  input: { entityId: string; canonicalName: string },
): Promise<{ entityId: string; previousName: string; canonicalName: string }> {
  const canonicalName = cleanEntityName(input.canonicalName);
  if (!canonicalName) throw new Error('a new name needs some text');

  const [existing] = await session.query<{ canonical_name: string }>(
    `select canonical_name from entities where user_id = $1 and entity_id = $2`,
    [userId, input.entityId],
  );
  if (!existing) throw new Error(`no entity ${input.entityId}`);

  await session.query(
    `update entities
        set canonical_name = $3, sort_name = $3, updated_at = now()
      where user_id = $1 and entity_id = $2`,
    [userId, input.entityId, canonicalName],
  );
  return { entityId: input.entityId, previousName: existing.canonical_name, canonicalName };
}

/** Fold one entity into another. Aliases move, their events are re-pointed, and the source row is
 *  deleted — in that order, in one transaction, so a partial merge is impossible. */
export async function mergeEntities(
  session: DbSession,
  userId: string,
  input: { sourceEntityId: string; targetEntityId: string },
): Promise<{
  mergedEntityId: string;
  intoEntityId: string;
  canonicalName: string;
  aliasesMoved: number;
  eventsMoved: number;
}> {
  if (input.sourceEntityId === input.targetEntityId) {
    throw new Error('merge_entities needs two different entities; these are the same id');
  }

  const [target] = await session.query<{ canonical_name: string }>(
    `select canonical_name from entities where user_id = $1 and entity_id = $2`,
    [userId, input.targetEntityId],
  );
  if (!target) throw new Error(`no entity ${input.targetEntityId} to merge into`);
  const [source] = await session.query<{ canonical_name: string }>(
    `select canonical_name from entities where user_id = $1 and entity_id = $2`,
    [userId, input.sourceEntityId],
  );
  if (!source) throw new Error(`no entity ${input.sourceEntityId} to merge from`);

  const movedAliases = await session.query<{ alias_id: string }>(
    `update entity_aliases set entity_id = $3
      where user_id = $1 and entity_id = $2
      returning alias_id`,
    [userId, input.sourceEntityId, input.targetEntityId],
  );
  const movedEvents = await session.query<{ event_id: string }>(
    `update events set subject_entity_id = $3
      where user_id = $1 and subject_entity_id = $2
      returning event_id`,
    [userId, input.sourceEntityId, input.targetEntityId],
  );
  await session.query(`delete from entities where user_id = $1 and entity_id = $2`, [
    userId,
    input.sourceEntityId,
  ]);
  await session.query(`update entities set updated_at = now() where user_id = $1 and entity_id = $2`, [
    userId,
    input.targetEntityId,
  ]);

  return {
    mergedEntityId: input.sourceEntityId,
    intoEntityId: input.targetEntityId,
    canonicalName: target.canonical_name,
    aliasesMoved: movedAliases.length,
    eventsMoved: movedEvents.length,
  };
}
