/**
 * @file orchestrator/src/tools/entityWriteTools.ts
 * @stamp 2026-11-16
 * @architectural-role IO Wrapper — the corrective tools over the events + entities spine
 * @description
 * Four writes that a projector cannot do: create an entity no source row produced, attach another
 * key to one, rename one, and merge two. Kept beside entityTools.ts rather than inside it because
 * that file's whole contract is "they only read" — a file whose preamble has to say "and four
 * writes" is two files.
 *
 * Every argument is narrowed before it reaches io/entityWrite.ts: kind and alias_kind are closed
 * vocabularies, a UUID is a UUID, and a name is text. Validation is not defensive noise here — the
 * handler receives whatever the model produced, and `additionalProperties: false` only binds a
 * conforming provider.
 *
 * The tools are deliberately not in the everyday set (defaultToolSet.ts). Creating and merging
 * entities is a correction, not a conversation move, and it stays reachable through
 * list_tools/load_tools like every other rarely-used capability.
 *
 * A conflict is reported as a returned value rather than a thrown error, because the useful reply is
 * "that alias is already Nan — merge them?" and a thrown error reaches the model as an opaque tool
 * failure. A genuine validation failure still throws.
 *
 * @api-declaration
 * createEntityWriteTools() — [create_entity, add_entity_alias, rename_entity, merge_entities]
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '../orchestrator/toolRegistry.js';
import { ALIAS_KINDS, isAliasKind, type AliasKind } from '../util/entityIdentity.js';
import {
  EntityConflict,
  attachAlias,
  createEntity,
  mergeEntities,
  renameEntity,
} from '../io/entityWrite.js';
import type { EntityKind } from '../io/entities.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTITY_KINDS: readonly EntityKind[] = ['person', 'organisation'];
const MAX_ALIASES = 10;

function argsRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function uuid(value: unknown, label: string): string {
  const raw = requiredString(value, label);
  if (!UUID_RE.test(raw)) throw new Error(`${label} must be a UUID`);
  return raw;
}

function entityKind(value: unknown): EntityKind {
  if (!ENTITY_KINDS.includes(value as EntityKind)) {
    throw new Error('kind must be "person" or "organisation"');
  }
  return value as EntityKind;
}

/** An alias as the model sent it: `{kind, value}` objects, or a bare string, which is read as a
 *  name. The bare form exists because "add Nan" is a likelier call than a two-field object, and a
 *  name is the only kind a bare string can unambiguously be. */
function aliasList(value: unknown): Array<{ kind: AliasKind; value: string }> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('aliases must be an array');
  if (value.length > MAX_ALIASES) throw new Error(`at most ${MAX_ALIASES} aliases at once`);
  return value.map((entry, index) => {
    if (typeof entry === 'string') return { kind: 'name' as AliasKind, value: entry };
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`aliases[${index}] must be a string or a {kind, value} object`);
    }
    const record = entry as Record<string, unknown>;
    if (!isAliasKind(record.kind)) {
      throw new Error(`aliases[${index}].kind must be one of ${ALIAS_KINDS.join(', ')}`);
    }
    return { kind: record.kind, value: requiredString(record.value, `aliases[${index}].value`) };
  });
}

/** Turn the "key already taken" failure into a reply the model can act on. Any other error is a
 *  real one and keeps propagating. */
function asConflictReply(err: unknown): Record<string, unknown> | undefined {
  if (!(err instanceof EntityConflict)) return undefined;
  return {
    created: false,
    conflict: {
      aliasKind: err.aliasKind,
      aliasValue: err.aliasValue,
      existingEntityId: err.entityId,
      existingCanonicalName: err.canonicalName,
    },
    hint: 'That key already belongs to an entity. If they are the same party, call merge_entities instead.',
    reason: err.message,
  };
}

export function createEntityWriteTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: 'create_entity',
        description:
          'Create a canonical person or organisation that the event spine does not already know about — ' +
          'the plumber who never emails, a relative with no address on file. An entity is a party that ' +
          'events happen to or about, which has no table of its own, so do not use this for a note, a ' +
          'recipe, a book or a calendar event. The name becomes a lookup key automatically; add an email ' +
          'or merchant name only when the house actually has one. If a supplied key is already taken, the ' +
          'result carries a conflict instead of creating a duplicate — merge rather than rename in that case.',
        parameters: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: [...ENTITY_KINDS],
              description: 'person or organisation. A display label: organisations get spend by month.',
            },
            canonical_name: { type: 'string', description: 'The name to show, e.g. "Nan" or "The Plumber".' },
            aliases: {
              type: 'array',
              description:
                'Optional extra lookup keys. A bare string is read as a name alias. An email alias must be ' +
                'one address; a merchant_name is how a shop appears on a receipt.',
              items: {
                anyOf: [
                  { type: 'string' },
                  {
                    type: 'object',
                    properties: {
                      kind: { type: 'string', enum: [...ALIAS_KINDS] },
                      value: { type: 'string' },
                    },
                    required: ['kind', 'value'],
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
          required: ['kind', 'canonical_name'],
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        try {
          const entity = await createEntity(ctx.db, ctx.userId, {
            kind: entityKind(a.kind),
            canonicalName: requiredString(a.canonical_name, 'canonical_name'),
            aliases: aliasList(a.aliases),
          });
          return { created: true, ...entity };
        } catch (err) {
          const reply = asConflictReply(err);
          if (reply) return reply;
          throw err;
        }
      },
    },
    {
      definition: {
        name: 'add_entity_alias',
        description:
          'Attach another lookup key to an existing person or organisation — a second email address, the ' +
          'way a shop appears on a receipt, or a nickname. This is what makes a future email or purchase ' +
          'resolve to the right entity instead of creating a duplicate. Returns alreadyOwned when the ' +
          'entity already had that key, and a conflict when another entity owns it.',
        parameters: {
          type: 'object',
          properties: {
            entity_id: { type: 'string', description: 'The entity UUID (from list_entities).' },
            kind: { type: 'string', enum: [...ALIAS_KINDS], description: 'What the value is.' },
            value: { type: 'string', description: 'The address, merchant string or name.' },
          },
          required: ['entity_id', 'kind', 'value'],
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        if (!isAliasKind(a.kind)) throw new Error(`kind must be one of ${ALIAS_KINDS.join(', ')}`);
        try {
          return await attachAlias(ctx.db, ctx.userId, {
            entityId: uuid(a.entity_id, 'entity_id'),
            kind: a.kind,
            value: requiredString(a.value, 'value'),
          });
        } catch (err) {
          const reply = asConflictReply(err);
          if (reply) return reply;
          throw err;
        }
      },
    },
    {
      definition: {
        name: 'rename_entity',
        description:
          'Change the name shown for a person or organisation. The projectors never do this — a sender ' +
          'first seen as a bare address keeps that address until someone renames it — so this is the only ' +
          'way a canonical name improves after creation. Aliases are untouched.',
        parameters: {
          type: 'object',
          properties: {
            entity_id: { type: 'string', description: 'The entity UUID.' },
            canonical_name: { type: 'string', description: 'The new display name.' },
          },
          required: ['entity_id', 'canonical_name'],
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        return renameEntity(ctx.db, ctx.userId, {
          entityId: uuid(a.entity_id, 'entity_id'),
          canonicalName: requiredString(a.canonical_name, 'canonical_name'),
        });
      },
    },
    {
      definition: {
        name: 'merge_entities',
        description:
          'Fold one entity into another when they are the same party: aliases move, their events are ' +
          're-pointed, and the empty one is deleted. Use this for the duplicate a spelling variant or a ' +
          'second address produced. The target keeps its own name and kind. Safe to run twice; merging an ' +
          'entity into itself is refused.',
        parameters: {
          type: 'object',
          properties: {
            source_entity_id: { type: 'string', description: 'The duplicate to fold in and delete.' },
            target_entity_id: { type: 'string', description: 'The entity to keep.' },
          },
          required: ['source_entity_id', 'target_entity_id'],
          additionalProperties: false,
        },
      },
      handler: async (args, ctx) => {
        const a = argsRecord(args);
        return mergeEntities(ctx.db, ctx.userId, {
          sourceEntityId: uuid(a.source_entity_id, 'source_entity_id'),
          targetEntityId: uuid(a.target_entity_id, 'target_entity_id'),
        });
      },
    },
  ];
}
