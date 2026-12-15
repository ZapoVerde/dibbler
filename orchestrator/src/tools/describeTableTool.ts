/**
 * @file orchestrator/src/tools/describeTableTool.ts
 * @stamp 2026-10-18
 * @architectural-role IO Wrapper — the describe_table tool (docs/agent-sql.md C.1)
 * @description
 * Describes one table or view's columns (type, nullability, default, comment), constraints (primary
 * key, unique, check, foreign key with the referenced table) and indexes, from pg_catalog. This is
 * what lets the agent discover the real shape and relationships of both the application tables and
 * the tables it created itself, rather than guessing column names.
 *
 * Comments are returned wherever the schema has them (migration 0119 documents every table and the
 * columns whose names do not carry their meaning). They matter more than they look: without them the
 * agent sees `reasoning_tokens` and has to infer what it is billed for, and a `text` column that holds
 * ciphertext reads exactly like one that holds prose.
 *
 * The argument is resolved with to_regclass($1): Postgres parses it as an identifier (no injection)
 * against the agent's search_path (public, agent), so `recipes_meals` finds the application table
 * and `agent.receipts` the agent's. Only public/agent objects that the agent can SELECT are
 * describable — same authorized set as list_tables; anything else returns an error, not structure.
 * Read-only and not audited.
 *
 * @api-declaration
 * createDescribeTableTool(agentDb) — the describe_table RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected agent client)
 *     state_ownership: []
 *     external_io:     [Postgres (agent connection)]
 */

import type { DbSession, PostgresClient } from '../io/postgres.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';

const MAX_NAME_CHARS = 200;

const RESOLVE = `
  select c.oid::text as oid,
         n.nspname as schema,
         c.relname as name,
         obj_description(c.oid, 'pg_class') as "comment"
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.oid = to_regclass($1)
`;

const COLUMNS = `
  select a.attname as name,
         format_type(a.atttypid, a.atttypmod) as type,
         not a.attnotnull as nullable,
         pg_get_expr(d.adbin, d.adrelid) as "default",
         a.attnum as ordinal,
         col_description(a.attrelid, a.attnum) as "comment"
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = $1::oid and a.attnum > 0 and not a.attisdropped
   order by a.attnum
`;

const CONSTRAINTS = `
  select con.conname as name,
         con.contype as type,
         pg_get_constraintdef(con.oid) as definition,
         confrel.relname as references_table
    from pg_constraint con
    left join pg_class confrel on confrel.oid = con.confrelid
   where con.conrelid = $1::oid
   order by con.conname
`;

const INDEXES = `
  select ic.relname as name,
         i.indisunique as is_unique,
         i.indisprimary as is_primary,
         pg_get_indexdef(i.indexrelid) as definition
    from pg_index i
    join pg_class ic on ic.oid = i.indexrelid
   where i.indrelid = $1::oid
   order by ic.relname
`;

const CONSTRAINT_KINDS: Record<string, string> = {
  p: 'primary key',
  u: 'unique',
  c: 'check',
  f: 'foreign key',
  x: 'exclusion',
};

async function describe(session: DbSession, table: string) {
  const resolved = await session.query<{ oid: string; schema: string; name: string; comment: string | null }>(RESOLVE, [table]);
  const target = resolved[0];
  if (!target) return { error: `no table or view named "${table}"` };
  if (target.schema !== 'public' && target.schema !== 'agent') {
    return { error: 'only public and agent objects can be described' };
  }
  const describable = await session.query<{ ok: boolean }>(
    `select has_table_privilege($1::oid, 'SELECT') as ok`,
    [target.oid],
  );
  if (!describable[0]?.ok) return { error: `not authorized to read "${table}"` };

  const [columns, constraints, indexes] = await Promise.all([
    session.query<{
      name: string;
      type: string;
      nullable: boolean;
      default: string | null;
      ordinal: number;
      comment: string | null;
    }>(COLUMNS, [target.oid]),
    session.query<{ name: string; type: string; definition: string; references_table: string | null }>(
      CONSTRAINTS,
      [target.oid],
    ),
    session.query<{ name: string; is_unique: boolean; is_primary: boolean; definition: string }>(INDEXES, [
      target.oid,
    ]),
  ]);

  return {
    schema: target.schema,
    name: target.name,
    // The table's own comment, so a caller learns what the table is for without a second query.
    description: target.comment ?? undefined,
    columns: columns.map((c) => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      default: c.default,
      // Present only where someone wrote one. A column with no comment omits the key rather than
      // sending null, so the shape says "unknown" rather than "deliberately empty".
      ...(c.comment ? { description: c.comment } : {}),
    })),
    constraints: constraints.map((c) => ({
      name: c.name,
      kind: CONSTRAINT_KINDS[c.type] ?? c.type,
      definition: c.definition,
      referencesTable: c.references_table ?? undefined,
    })),
    indexes: indexes.map((i) => ({
      name: i.name,
      unique: i.is_unique,
      primary: i.is_primary,
      definition: i.definition,
    })),
  };
}

export function createDescribeTableTool(agentDb: PostgresClient): RegisteredTool {
  return {
    definition: {
      name: 'describe_table',
      description:
        'Describe one table or view: its purpose, columns, types, defaults, constraints (including foreign keys) and indexes. Pass an unqualified name such as recipes_meals (application table) or a schema-qualified one such as agent.receipts (an agent-created table). Column descriptions are present where the schema documents the column; read them before guessing what a field means.',
      parameters: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table name, optionally schema-qualified.' },
        },
        required: ['table'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const raw = (args as { table?: unknown } | null)?.table;
      const table = typeof raw === 'string' ? raw.trim() : '';
      if (!table) return { error: 'table is required' };
      if (table.length > MAX_NAME_CHARS) return { error: 'table name too long' };
      return agentDb.withUserScope(ctx.userId, (session) => describe(session, table));
    },
  };
}
