/**
 * @file orchestrator/src/tools/listTablesTool.ts
 * @stamp 2026-10-18
 * @architectural-role IO Wrapper — the list_tables tool (docs/agent-sql.md C.1)
 * @description
 * Lists the tables and views the agent can actually read, across the application (`public`) and
 * the agent's own (`agent`) schemas, from pg_catalog (information_schema omits the row estimate
 * and is fussier about what a non-owner sees). Read-only and not audited: it only reveals schema
 * the agent already has access to, so it is not part of Block B's executed-statement audit.
 *
 * Filtered to objects the agent holds SELECT on — the same authorized set run_sql can query —
 * so unauthorized system tables (provider_credentials, users, orchestrator_settings, llm_calls,
 * sql_audit) are neither listed nor implied. An agent table the agent created is included because
 * the agent owns it.
 *
 * @api-declaration
 * createListTablesTool(agentDb) — the list_tables RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected agent client)
 *     state_ownership: []
 *     external_io:     [Postgres (agent connection)]
 */

import type { PostgresClient } from '../io/postgres.js';
import type { RegisteredTool } from '../orchestrator/toolRegistry.js';

interface TableRow {
  schema: string;
  name: string;
  kind: string;
  estimated_rows: string | null;
  comment: string | null;
}

const QUERY = `
  select n.nspname as schema,
         c.relname as name,
         case c.relkind when 'r' then 'table' when 'p' then 'partitioned table'
                        when 'v' then 'view' when 'm' then 'materialized view' end as kind,
         nullif(c.reltuples::bigint, -1) as estimated_rows,
         obj_description(c.oid, 'pg_class') as "comment"
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'agent')
     and c.relkind in ('r', 'p', 'v', 'm')
     and has_table_privilege(c.oid, 'SELECT')
   order by n.nspname, c.relname
`;

export function createListTablesTool(agentDb: PostgresClient): RegisteredTool {
  return {
    definition: {
      name: 'list_tables',
      description:
        'List the tables and views available to the agent, in the application schema (public) and the agent schema (agent), with a rough row estimate. Use it to discover what exists before writing SQL.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, ctx) => {
      const rows = await agentDb.withUserScope(ctx.userId, (session) => session.query<TableRow>(QUERY));
      return rows.map((row) => ({
        schema: row.schema,
        name: row.name,
        kind: row.kind,
        estimatedRows: row.estimated_rows === null ? null : Number(row.estimated_rows),
        // One line per table for the browsing case: enough to pick the right table without a
        // describe_table round trip for each. Omitted when the table has no comment, so absence
        // reads as "undocumented" rather than as an empty description.
        ...(row.comment
          ? { description: row.comment.length > 160 ? `${row.comment.slice(0, 157)}…` : row.comment }
          : {}),
      }));
    },
  };
}
