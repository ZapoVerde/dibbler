// Verifies the entity correction path (db/migrations/0144, io/entityWrite.ts, tools/entityWriteTools.ts).
//
// Part 1 is structural: the migration must widen the alias vocabulary, keep the uniqueness key that
// makes resolution exact, and grant the agent role the asymmetric set (CRUD on the two authored
// tables, SELECT on the projection).
// Part 2 covers the pure key normalisation for the new `name` kind.
// Part 3 drives the real write functions through a Postgres-shaped fake pool — the same boundary
// every other spine script fakes — including the property the whole feature exists for: a manual
// alias survives a projection, and the projector does not overwrite the name a member gave it.
// Part 4 covers the tool surface: registration, argument validation, and a conflict returned as a
// value rather than thrown.
// Part 5 checks the live database when the containers are up; it skips otherwise, like
// verify-entities.mjs.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPostgresClient } from '../dist/io/postgres.js';
import { resolveByAlias } from '../dist/io/eventProjectionStore.js';
import { attachAlias, createEntity, mergeEntities, renameEntity } from '../dist/io/entityWrite.js';
import { createEntityWriteTools } from '../dist/tools/entityWriteTools.js';
import { normalizeEntityAlias } from '../dist/util/entityIdentity.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const USER_A = '11111111-1111-1111-1111-111111111111';
const USER_B = '22222222-2222-2222-2222-222222222222';

// --- Part 1: migration structure ------------------------------------------------

{
  const path = fileURLToPath(new URL('../../db/migrations/0144_entity_corrections.sql', import.meta.url));
  const sql = readFileSync(path, 'utf8').toLowerCase();
  assert(
    sql.includes("'email', 'merchant_name', 'name'"),
    'the migration widens the alias vocabulary to include the manual name kind',
  );
  assert(
    sql.includes('drop constraint if exists entity_aliases_alias_kind_check') &&
      sql.includes('add constraint entity_aliases_alias_kind_check'),
    'the alias-kind CHECK is replaced rather than added alongside a stale one',
  );
  assert(
    sql.includes('grant select, insert, update, delete on entities, entity_aliases') &&
      sql.includes('grant select on events'),
    'the agent gets CRUD on the authored tables and SELECT only on the projection',
  );
  assert(
    sql.includes("rolname = 'dibbler_agent'"),
    'the grant is skipped with a notice when agent SQL is off, rather than failing',
  );
  assert(
    sql.includes('no canonical table of its own'),
    'the migration states the definition of an entity in its own header',
  );
  assert(
    !sql.includes('alter table entities enable row level security'),
    'the migration does not re-declare RLS the spine already has',
  );
}

// --- Part 2: the name key -------------------------------------------------------

{
  assert(normalizeEntityAlias('name', '  The   Plumber ') === 'the plumber', 'name keys trim, lowercase and collapse spaces');
  assert(normalizeEntityAlias('merchant_name', '  Woolworths  South') === 'woolworths south', 'merchant keys keep their existing rule');
  assert(normalizeEntityAlias('email', ' Nan@Example.COM ') === 'nan@example.com', 'email keys trim and lowercase');
  assert(normalizeEntityAlias('email', 'not an address') === null, 'a bad address yields no key');
  assert(normalizeEntityAlias('name', '   ') === null, 'a blank name yields no key');
}

// --- Fake pool: just enough Postgres for the write path -------------------------

function createFakePool(fake) {
  const normal = (sql) => sql.replace(/\s+/g, ' ').trim().toLowerCase();
  let scopedUser;

  const client = {
    async query(sql, params = []) {
      const q = normal(sql);
      if (q === 'begin' || q === 'commit' || q === 'rollback') return { rows: [] };
      if (q.includes('set_config')) {
        scopedUser = params[0];
        return { rows: [] };
      }

      if (q.startsWith('select a.entity_id, e.kind from entity_aliases a')) {
        const [, aliasKind, aliasValue] = params;
        const alias = fake.aliases.find(
          (row) => row.user_id === scopedUser && row.alias_kind === aliasKind && row.alias_value === aliasValue,
        );
        if (!alias) return { rows: [] };
        const entity = fake.entities.find((row) => row.entity_id === alias.entity_id);
        return { rows: [{ entity_id: alias.entity_id, kind: entity?.kind ?? 'person' }] };
      }

      if (q.startsWith('update entities e set kind')) {
        const [, entityId, kind] = params;
        const entity = fake.entities.find(
          (row) => row.user_id === scopedUser && row.entity_id === entityId,
        );
        const claimed = fake.aliases.some(
          (row) => row.entity_id === entityId && row.source === 'manual',
        );
        if (entity && !claimed) entity.kind = kind;
        return { rows: [] };
      }

      if (q.startsWith('select a.entity_id, e.canonical_name from entity_aliases a')) {
        const [, aliasKind, aliasValue] = params;
        const alias = fake.aliases.find(
          (row) => row.user_id === scopedUser && row.alias_kind === aliasKind && row.alias_value === aliasValue,
        );
        if (!alias) return { rows: [] };
        const entity = fake.entities.find((row) => row.entity_id === alias.entity_id);
        return { rows: [{ entity_id: alias.entity_id, canonical_name: entity.canonical_name }] };
      }

      if (q.startsWith('select entity_id from entity_aliases')) {
        const [, aliasKind, aliasValue] = params;
        const alias = fake.aliases.find(
          (row) => row.user_id === scopedUser && row.alias_kind === aliasKind && row.alias_value === aliasValue,
        );
        return { rows: alias ? [{ entity_id: alias.entity_id }] : [] };
      }

      if (q.startsWith('insert into entities')) {
        const [userId, kind, canonicalName] = params;
        const row = {
          entity_id: randomUUID(),
          user_id: userId,
          kind,
          canonical_name: canonicalName,
          sort_name: canonicalName,
          created_at: fake.now,
          updated_at: fake.now,
        };
        fake.entities.push(row);
        return { rows: [{ entity_id: row.entity_id }] };
      }

      if (q.startsWith('insert into entity_aliases')) {
        const [userId, entityId, aliasKind, aliasValue] = params;
        const clash = fake.aliases.some(
          (row) => row.user_id === userId && row.alias_kind === aliasKind && row.alias_value === aliasValue,
        );
        if (clash) return { rows: [] };
        const row = {
          alias_id: randomUUID(),
          user_id: userId,
          entity_id: entityId,
          alias_kind: aliasKind,
          alias_value: aliasValue,
          // The write path hard-codes the provenance literal rather than taking it as an argument,
          // so it is read back out of the statement — that is what makes the "a member-made alias
          // is recorded as manual" assertion test the SQL, not the caller.
          source: q.includes("'manual'") ? 'manual' : null,
          source_id: null,
          created_at: fake.now,
        };
        fake.aliases.push(row);
        return { rows: [{ alias_id: row.alias_id }] };
      }

      if (q.startsWith('select canonical_name from entities')) {
        const [, entityId] = params;
        const entity = fake.entities.find((row) => row.user_id === scopedUser && row.entity_id === entityId);
        return { rows: entity ? [{ canonical_name: entity.canonical_name }] : [] };
      }

      if (q.startsWith('update entities set canonical_name')) {
        const [, entityId, canonicalName] = params;
        const entity = fake.entities.find((row) => row.user_id === scopedUser && row.entity_id === entityId);
        if (!entity) return { rows: [] };
        entity.canonical_name = canonicalName;
        entity.sort_name = canonicalName;
        entity.updated_at = fake.nextNow();
        return { rows: [{ entity_id: entity.entity_id }] };
      }

      if (q.startsWith('update entity_aliases set entity_id')) {
        const [, sourceId, targetId] = params;
        const moved = fake.aliases.filter((row) => row.user_id === scopedUser && row.entity_id === sourceId);
        for (const row of moved) row.entity_id = targetId;
        return { rows: moved.map((row) => ({ alias_id: row.alias_id })) };
      }

      if (q.startsWith('update events set subject_entity_id')) {
        const [, sourceId, targetId] = params;
        const moved = fake.events.filter((row) => row.user_id === scopedUser && row.subject_entity_id === sourceId);
        for (const row of moved) row.subject_entity_id = targetId;
        return { rows: moved.map((row) => ({ event_id: row.event_id })) };
      }

      if (q.startsWith('update entities set updated_at')) {
        const [, entityId] = params;
        const entity = fake.entities.find((row) => row.user_id === scopedUser && row.entity_id === entityId);
        if (entity) entity.updated_at = fake.nextNow();
        return { rows: [] };
      }

      if (q.startsWith('delete from entities')) {
        const [, entityId] = params;
        const before = fake.entities.length;
        fake.entities = fake.entities.filter(
          (row) => !(row.user_id === scopedUser && row.entity_id === entityId),
        );
        return { rows: [], removed: before - fake.entities.length };
      }

      throw new Error(`fake pool does not understand: ${q.slice(0, 120)}`);
    },
    release() {},
  };

  return { async connect() { return client; } };
}

function emptyFake() {
  let tick = 0;
  return {
    entities: [],
    aliases: [],
    events: [],
    now: '2026-11-16T00:00:00.000Z',
    nextNow() {
      tick += 1;
      return new Date(Date.parse('2026-11-16T00:00:00.000Z') + tick * 1000).toISOString();
    },
  };
}

// --- Part 3: the write path -----------------------------------------------------

{
  const fake = emptyFake();
  const db = createPostgresClient(createFakePool(fake));

  const nan = await db.withUserScope(USER_A, (session) =>
    createEntity(session, USER_A, { kind: 'person', canonicalName: '  Nan  ' }),
  );
  assert(nan.canonicalName === 'Nan', 'a created entity keeps the name it was given, trimmed');
  assert(fake.entities.length === 1 && fake.entities[0].user_id === USER_A, 'the entity is scoped to the caller');
  assert(
    fake.aliases.length === 1 && fake.aliases[0].alias_kind === 'name' && fake.aliases[0].alias_value === 'nan',
    'the name becomes a normalised key, so the entity is reachable at all',
  );
  assert(fake.aliases[0].source === 'manual', 'a member-made alias is recorded as manual');

  let conflict;
  try {
    await db.withUserScope(USER_A, (session) =>
      createEntity(session, USER_A, {
        kind: 'person',
        canonicalName: 'Grandma',
        aliases: [{ kind: 'name', value: ' nan ' }],
      }),
    );
  } catch (err) {
    conflict = err;
  }
  assert(conflict?.name === 'EntityConflict', 'creating over a taken key raises a conflict');
  assert(conflict?.entityId === nan.entityId, 'the conflict names the entity that already owns the key');
  assert(fake.entities.length === 1, 'a conflicted create leaves no half-made entity behind');

  const sameInOtherHousehold = await db.withUserScope(USER_B, (session) =>
    createEntity(session, USER_B, { kind: 'person', canonicalName: 'Nan' }),
  );
  assert(
    sameInOtherHousehold.entityId !== nan.entityId && fake.aliases.length === 2,
    'the same key in another household is a different entity — identity is per member',
  );

  // A projector resolving the same key as a member did must land on the member's entity, name
  // untouched. This is the property the whole feature exists for.
  const resolved = await db.withUserScope(USER_A, (session) =>
    resolveByAlias(session, USER_A, {
      kind: 'person',
      canonicalName: 'noreply@plumbing.example',
      aliasKind: 'name',
      aliasValue: 'nan',
      source: 'email_classifications',
      sourceId: 'msg-1',
    }),
  );
  assert(resolved.entityId === nan.entityId && resolved.createdEntity === false, 'a projection reuses an entity a member created');
  assert(
    fake.entities.find((row) => row.entity_id === nan.entityId).canonical_name === 'Nan',
    'the projector does not overwrite the name a member chose',
  );

  const attached = await db.withUserScope(USER_A, (session) =>
    attachAlias(session, USER_A, {
      entityId: nan.entityId,
      kind: 'email',
      value: ' NAN@Example.com ',
    }),
  );
  assert(attached.aliasValue === 'nan@example.com' && attached.alreadyOwned === false, 'an email alias is normalised before it is stored');

  const again = await db.withUserScope(USER_A, (session) =>
    attachAlias(session, USER_A, { entityId: nan.entityId, kind: 'email', value: 'nan@example.com' }),
  );
  assert(again.alreadyOwned === true, 're-attaching a key the entity already owns is a no-op, not an error');

  let crossHousehold;
  try {
    await db.withUserScope(USER_A, (session) =>
      attachAlias(session, USER_A, { entityId: sameInOtherHousehold.entityId, kind: 'name', value: 'nan' }),
    );
  } catch (err) {
    crossHousehold = err;
  }
  assert(
    crossHousehold instanceof Error && /no entity/.test(crossHousehold.message),
    'an entity in another household is invisible here, not silently aliased',
  );

  fake.entities.push({
    entity_id: randomUUID(),
    user_id: USER_A,
    kind: 'person',
    canonical_name: 'nan',
    sort_name: 'nan',
    created_at: fake.now,
    updated_at: fake.now,
  });
  const otherNanId = fake.entities.at(-1).entity_id;
  fake.aliases.push({
    alias_id: randomUUID(),
    user_id: USER_A,
    entity_id: otherNanId,
    alias_kind: 'merchant_name',
    alias_value: 'nan the plumber',
    source: 'purchases',
    source_id: null,
    created_at: fake.now,
  });
  fake.events.push({
    event_id: randomUUID(),
    user_id: USER_A,
    subject_entity_id: otherNanId,
    kind: 'purchase',
    occurred_at: '2026-10-01T00:00:00.000Z',
    source: 'purchases',
    source_id: 'img-1',
  });

  const renamed = await db.withUserScope(USER_A, (session) =>
    renameEntity(session, USER_A, { entityId: otherNanId, canonicalName: 'Nan the Plumber' }),
  );
  assert(renamed.previousName === 'nan' && renamed.canonicalName === 'Nan the Plumber', 'rename reports what it replaced');
  const renamedRow = fake.entities.find((row) => row.entity_id === otherNanId);
  assert(renamedRow.updated_at !== renamedRow.created_at, 'rename is the one place updated_at actually moves');

  const merged = await db.withUserScope(USER_A, (session) =>
    mergeEntities(session, USER_A, { sourceEntityId: otherNanId, targetEntityId: nan.entityId }),
  );
  assert(merged.aliasesMoved === 1 && merged.eventsMoved === 1, 'merge moves every alias and event of the duplicate');  assert(!fake.entities.some((row) => row.entity_id === otherNanId), 'merge deletes the emptied entity');
  assert(
    fake.aliases.filter((row) => row.entity_id === nan.entityId).length === 3,
    'the surviving entity now answers to all three keys',
  );
  assert(
    fake.events.find((row) => row.source_id === 'img-1').subject_entity_id === nan.entityId,
    'merged events re-point at the surviving entity',
  );

  const twice = await db.withUserScope(USER_A, (session) =>
    mergeEntities(session, USER_A, { sourceEntityId: otherNanId, targetEntityId: nan.entityId }),
  ).catch((err) => err);
  assert(twice instanceof Error, 'a merge of a deleted entity fails loudly rather than reporting a phantom move');

  let selfMerge;
  try {
    await db.withUserScope(USER_A, (session) =>
      mergeEntities(session, USER_A, { sourceEntityId: nan.entityId, targetEntityId: nan.entityId }),
    );
  } catch (err) {
    selfMerge = err;
  }
  assert(selfMerge instanceof Error, 'merging an entity into itself is refused');
}

// --- Part 4: the tool surface ---------------------------------------------------

{
  const tools = createEntityWriteTools();
  assert(
    tools.map((tool) => tool.definition.name).sort().join(',') ===
      'add_entity_alias,create_entity,merge_entities,rename_entity',
    'the four corrective tools are registered from one factory',
  );
  for (const tool of tools) {
    assert(
      tool.definition.parameters.additionalProperties === false,
      `${tool.definition.name} rejects unknown arguments`,
    );
  }

  const fake = emptyFake();
  const db = createPostgresClient(createFakePool(fake));
  const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));

  const rejects = [
    ['create_entity', { kind: 'robot', canonical_name: 'X' }],
    ['create_entity', { kind: 'person', canonical_name: '   ' }],
    ['create_entity', { kind: 'person', canonical_name: 'X', aliases: [{ kind: 'nickname', value: 'y' }] }],
    ['create_entity', { kind: 'person', canonical_name: 'X', aliases: [{ kind: 'email', value: 'not-an-address' }] }],
    ['add_entity_alias', { entity_id: 'nope', kind: 'email', value: 'a@b.co' }],
    ['add_entity_alias', { entity_id: randomUUID(), kind: 'profession', value: 'a' }],
    ['rename_entity', { entity_id: randomUUID(), canonical_name: '' }],
    ['merge_entities', { source_entity_id: randomUUID() }],
  ];
  for (const [name, args] of rejects) {
    let rejected = false;
    try {
      await db.withUserScope(USER_A, (session) =>
        byName.get(name).handler(args, { userId: USER_A, db: session }),
      );
    } catch {
      rejected = true;
    }
    assert(rejected, `${name} rejects ${JSON.stringify(args)}`);
  }

  const created = await db.withUserScope(USER_A, (session) =>
    byName.get('create_entity').handler(
      { kind: 'organisation', canonical_name: 'The Plumber', aliases: ['plumbing co'] },
      { userId: USER_A, db: session },
    ),
  );
  assert(created.created === true && created.aliases.length === 2, 'create_entity returns the entity and every key it stored');

  const clashing = await db.withUserScope(USER_A, (session) =>
    byName.get('create_entity').handler(
      { kind: 'person', canonical_name: 'Someone Else', aliases: [{ kind: 'name', value: 'plumbing co' }] },
      { userId: USER_A, db: session },
    ),
  );
  assert(clashing.created === false && clashing.conflict.existingEntityId === created.entityId, 'a conflict returns the owner instead of throwing');
  assert(typeof clashing.hint === 'string' && clashing.hint.includes('merge_entities'), 'the conflict reply points at merge_entities');

  const missing = await db.withUserScope(USER_A, (session) =>
    byName.get('rename_entity').handler(
      { entity_id: randomUUID(), canonical_name: 'Ghost' },
      { userId: USER_A, db: session },
    ),
  ).catch((err) => err);
  assert(missing instanceof Error && /no entity/.test(missing.message), 'renaming an unknown entity is an error the model can read');
}

// --- Part 5: live database ------------------------------------------------------

function dockerReady() {
  try {
    execFileSync('docker', ['inspect', 'dibbler-postgres'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', 'dibbler-postgres', 'psql', '-U', 'dibbler_admin', '-d', 'dibbler', '-tAc', sql],
    { encoding: 'utf8' },
  ).trim();
}

if (!dockerReady()) {
  console.log('skip: live Postgres container not available; skipping applied-migration checks');
} else {
  try {
    const check = psql(
      "select pg_get_constraintdef(oid) from pg_constraint where conname = 'entity_aliases_alias_kind_check'",
    );
    assert(check.includes("'name'"), 'the live alias-kind constraint accepts the name kind');

    const agentGrants = psql(
      "select table_name || ':' || string_agg(privilege_type, '+' order by privilege_type) from information_schema.role_table_grants where grantee = 'dibbler_agent' and table_name in ('entities','entity_aliases','events') group by table_name order by table_name",
    )
      .split('\n')
      .filter(Boolean);
    assert(
      agentGrants.length === 3,
      `the live agent role can reach all three spine tables (${agentGrants.length ? agentGrants.join(' | ') : 'none'})`,
    );
    const eventsGrant = agentGrants.find((row) => row.startsWith('events:'));
    assert(eventsGrant === 'events:SELECT', 'the live agent role may read the projection but not write it');
  } catch (err) {
    assert(false, `live database verification failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

if (process.exitCode) {
  console.error('\nentity corrections verification FAILED');
  process.exit(1);
}
console.log('\nentity corrections verification passed');
