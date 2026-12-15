// Proves Block C's wiring (docs/agent-sql.md): query-shaped statements run behind a server-side
// cursor (fetch capped), non-query statements execute directly, the recognized cursor-
// incompatibility fallback fires ONLY for a data-modifying CTE, every other error propagates
// without a retry, and the introspection tools map pg_catalog rows into their result shapes.
// Fakes sit at the pool boundary only; the real postgres.ts transaction logic is exercised.

import { createRunSqlTool } from '../dist/tools/runSqlTool.js';
import { createListTablesTool } from '../dist/tools/listTablesTool.js';
import { createDescribeTableTool } from '../dist/tools/describeTableTool.js';
import { createCoreTools } from '../dist/tools/coreTools.js';
import { createPostgresClient } from '../dist/io/postgres.js';

let failures = 0;
function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    failures++;
  } else {
    console.log(`ok: ${message}`);
  }
}

const ALICE = '11111111-1111-1111-1111-111111111111';
const CONTROL = ['BEGIN', 'COMMIT', 'ROLLBACK', 'SET TRANSACTION READ ONLY'];

function fakePool(label, respond, events = []) {
  return {
    async connect() {
      return {
        async query(sqlOrConfig, params = []) {
          const extended = typeof sqlOrConfig !== 'string';
          const text = extended ? sqlOrConfig.text : sqlOrConfig;
          events.push({ label, text, params, extended });
          if (CONTROL.includes(text) || text.includes('set_config')) return { rows: [] };
          if (/^(savepoint|rollback to savepoint|release savepoint|close )/.test(text)) return { rows: [] };
          return respond(text, params, extended);
        },
        release() {},
      };
    },
  };
}

const auditRespond = async (text) => {
  if (text.includes('sql_audit')) return { rows: [] };
  throw new Error(`unexpected audit query: ${text}`);
};

function makeTool(agentRespond) {
  const events = [];
  const tool = createRunSqlTool({
    agentDb: createPostgresClient(fakePool('agent', agentRespond, events)),
    auditDb: createPostgresClient(fakePool('audit', auditRespond, events)),
    prepareCheckpoint: async () => ({ ok: true }),
  });
  return { tool, events };
}

const baseAgent = (text, _p, extended) => {
  if (extended && text.startsWith('declare')) return { rows: [], command: 'DECLARE CURSOR', rowCount: 0 };
  if (extended && text.startsWith('fetch')) return { rows: [{ n: 1 }], command: 'FETCH', rowCount: 1 };
  if (extended) return { rows: [{ n: 1 }], command: 'SELECT', rowCount: 1 };
  throw new Error(`unexpected simple agent query: ${text}`);
};

const has = (events, label, pred) => events.some((e) => e.label === label && pred(e));

// A. query-shaped -> server-side cursor, capped fetch.
{
  const { tool, events } = makeTool(baseAgent);
  const result = await tool.handler({ statement: 'select 1' }, { userId: ALICE, db: {} });
  assert(result.command === 'FETCH', 'a query-shaped statement returns via the cursor (command FETCH)');
  assert(has(events, 'agent', (e) => e.text === 'savepoint agent_sql_cursor_sp'), 'the cursor path opens a savepoint');
  assert(
    has(events, 'agent', (e) => e.extended && e.text === 'declare agent_sql_cur no scroll cursor for select 1'),
    'the cursor is declared FOR the user statement (extended protocol)',
  );
  assert(
    has(events, 'agent', (e) => e.extended && e.text === 'fetch forward 201 from agent_sql_cur'),
    'it fetches MAX_ROWS+1 server-side (not an unbounded materialization)',
  );
  assert(has(events, 'agent', (e) => e.text === 'close agent_sql_cur'), 'the cursor is closed');
}

// A2. cursor overflow -> truncated before the model sees it.
{
  const respond = (text, _p, extended) => {
    if (extended && text.startsWith('declare')) return { rows: [], command: 'DECLARE CURSOR', rowCount: 0 };
    if (extended && text.startsWith('fetch'))
      return { rows: Array.from({ length: 201 }, (_, i) => ({ i })), command: 'FETCH', rowCount: 201 };
    return { rows: [], command: 'SELECT', rowCount: 0 };
  };
  const { tool } = makeTool(respond);
  const result = await tool.handler({ statement: 'select * from agent.big' }, { userId: ALICE, db: {} });
  assert(result.rows.length === 200 && result.truncated === true, 'a cursor overflow is capped at 200 with truncated=true');
}

// B. non-query -> direct execution, no cursor.
{
  const respond = (text, _p, extended) => {
    if (extended) return { rows: [], command: 'UPDATE', rowCount: 0 };
    throw new Error(`unexpected simple agent query: ${text}`);
  };
  const { tool, events } = makeTool(respond);
  const stmt = 'update notes set title = title where false';
  const result = await tool.handler({ statement: stmt }, { userId: ALICE, db: {} });
  assert(result.command === 'UPDATE', 'a non-query statement executes directly');
  assert(!has(events, 'agent', (e) => e.text.startsWith('declare')), 'no cursor is declared for a non-query');
  assert(has(events, 'agent', (e) => e.extended && e.text === stmt), 'the raw statement runs through the extended protocol');
}

// C. data-modifying CTE -> recognized fallback to direct.
{
  const stmt = 'with x as (select 1) insert into agent.t select * from x';
  const respond = (text, _p, extended) => {
    if (extended && text.startsWith('declare') && text.includes('insert')) {
      const err = new Error('syntax error at or near "insert"');
      err.code = '42601';
      err.position = String(text.indexOf('insert') + 1);
      throw err;
    }
    if (extended && text.startsWith('declare')) return { rows: [], command: 'DECLARE CURSOR', rowCount: 0 };
    if (extended && text.startsWith('fetch')) return { rows: [], command: 'FETCH', rowCount: 0 };
    if (extended) return { rows: [], command: 'INSERT', rowCount: 1 };
    throw new Error(`unexpected simple agent query: ${text}`);
  };
  const { tool, events } = makeTool(respond);
  const result = await tool.handler({ statement: stmt }, { userId: ALICE, db: {} });
  assert(result.command === 'INSERT' && result.rowCount === 1, 'a WITH...INSERT falls back to direct and runs');
  assert(has(events, 'agent', (e) => e.text === 'rollback to savepoint agent_sql_cursor_sp'), 'the fallback rolls back to the savepoint');
  assert(has(events, 'agent', (e) => e.extended && e.text === stmt), 'the raw statement is re-run through the extended protocol');
}

// D. permission error -> propagates, NEVER retried as a direct statement.
{
  const stmt = 'select * from provider_credentials';
  const respond = (text, _p, extended) => {
    if (extended && text.startsWith('declare')) {
      const err = new Error('permission denied for table provider_credentials');
      err.code = '42501';
      throw err;
    }
    if (extended) return { rows: [], command: 'SELECT', rowCount: 0 };
    throw new Error(`unexpected simple agent query: ${text}`);
  };
  const { tool, events } = makeTool(respond);
  const result = await tool.handler({ statement: stmt }, { userId: ALICE, db: {} });
  assert(/permission denied/.test(result.error ?? ''), 'a permission error surfaces to the model');
  assert(!has(events, 'agent', (e) => e.extended && e.text === stmt), 'a permission error is NOT retried as a direct statement');
  assert(
    has(events, 'agent', (e) => e.extended && e.text.startsWith('declare')),
    'the statement was attempted exactly once (via the cursor)',
  );
}

// E. list_tables maps pg_catalog rows.
{
  const respond = async (text) => {
    if (text.includes('has_table_privilege')) {
      return {
        rows: [
          { schema: 'agent', name: 'receipts', kind: 'table', estimated_rows: null, comment: null },
          { schema: 'public', name: 'recipes_meals', kind: 'table', estimated_rows: '12', comment: 'Recipes and meal-plan entries.' },
          { schema: 'public', name: 'long_comment', kind: 'table', estimated_rows: '0', comment: 'x'.repeat(300) },
        ],
      };
    }
    throw new Error(`unexpected list_tables query: ${text}`);
  };
  const tool = createListTablesTool(createPostgresClient(fakePool('agent', respond)));
  const result = await tool.handler({}, { userId: ALICE, db: {} });
  assert(result.length === 3 && result[1].name === 'recipes_meals' && result[1].estimatedRows === 12, 'list_tables maps rows');
  assert(result[0].schema === 'agent' && result[0].estimatedRows === null, 'list_tables keeps a null estimate as null');
  assert(result[1].description === 'Recipes and meal-plan entries.', 'list_tables carries the table comment so a caller can pick without a describe round trip');
  assert(result[0].description === undefined, 'an undocumented table omits the description rather than sending an empty one');
  assert(result[2].description.length <= 160 && result[2].description.endsWith('…'), 'a long comment is truncated, keeping the browse output one line per table');
}

// F. describe_table shapes + guards.
{
  const respond = async (text, params) => {
    if (text.includes('to_regclass')) {
      if (params[0] === 'missing') return { rows: [] };
      if (params[0] === 'pg_class') return { rows: [{ oid: '9', schema: 'pg_catalog', name: 'pg_class' }] };
      if (params[0] === 'secret') return { rows: [{ oid: '7', schema: 'public', name: 'provider_credentials' }] };
      return { rows: [{ oid: '123', schema: 'agent', name: 'receipts', comment: 'Rows extracted from a receipt image.' }] };
    }
    if (text.includes('has_table_privilege')) return { rows: [{ ok: params[0] !== '7' }] };
    if (text.includes('pg_attribute'))
      return {
        rows: [
          { name: 'id', type: 'uuid', nullable: false, default: 'gen_random_uuid()', ordinal: 1, comment: null },
          { name: 'total_cents', type: 'integer', nullable: true, default: null, ordinal: 2, comment: 'Stored in cents to avoid float rounding.' },
        ],
      };
    if (text.includes('pg_constraint'))
      return { rows: [{ name: 'receipts_pkey', type: 'p', definition: 'PRIMARY KEY (id)', references_table: null }] };
    if (text.includes('pg_index'))
      return { rows: [{ name: 'receipts_pkey', is_unique: true, is_primary: true, definition: 'CREATE UNIQUE INDEX ...' }] };
    throw new Error(`unexpected describe query: ${text}`);
  };
  const tool = createDescribeTableTool(createPostgresClient(fakePool('agent', respond)));
  const result = await tool.handler({ table: 'agent.receipts' }, { userId: ALICE, db: {} });
  assert(result.schema === 'agent' && result.columns[0].name === 'id', 'describe_table returns columns');
  assert(result.description === 'Rows extracted from a receipt image.', 'describe_table carries the table comment');
  assert(result.columns[1].description === 'Stored in cents to avoid float rounding.', 'a documented column carries its description');
  assert(result.columns[0].description === undefined, 'an undocumented column omits the key rather than sending null');
  assert(result.constraints[0].kind === 'primary key' && result.indexes[0].unique === true, 'describe_table maps constraints and indexes');
  assert((await tool.handler({ table: 'missing' }, { userId: ALICE, db: {} })).error?.startsWith('no table'), 'unknown table -> error');
  assert((await tool.handler({ table: 'pg_class' }, { userId: ALICE, db: {} })).error?.includes('public and agent'), 'non-public/agent object -> error');
  assert((await tool.handler({ table: 'secret' }, { userId: ALICE, db: {} })).error?.includes('not authorized'), 'unauthorized table -> error');
}

// G. registration: introspection and run_sql exist only with an agent identity. The two image
// tools and the entity/current-chat tools are unconditional — read_image needs nothing but the
// connection registry and settings, and the entity/current-chat tools need only the
// request-scoped DbSession. The four corrective entity tools come from the same unconditional
// group: they write entities/entity_aliases through the app role, not the agent role.
{
  const auditOnly = createPostgresClient(fakePool('audit', auditRespond));
  const imageConnections = { async resolveActive() { return undefined; } };
  const readImage = {
    db: auditOnly,
    settings: { async get() { return undefined; }, async set() {} },
    chatStore: { async save() { return 'x'; }, async read() { throw new Error('none'); } },
    visionStore: { async save() { return 'x'; }, async read() { throw new Error('none'); } },
    visionModels: async () => [],
    llmForVisionModel: async () => { throw new Error('unused'); },
  };
  const withoutAgent = createCoreTools({ agentDb: undefined, db: auditOnly, recovery: { maxDbBytes: 1e12, budgetBytes: 1e12, pollTimeoutMs: 100, pollIntervalMs: 5, workerHeartbeatMaxMs: 1e12 }, imageConnections, readImage });
  assert(withoutAgent.every((tool) => tool.definition.name !== 'run_sql'), 'no agentDb -> no core agent tools');
  const withAgent = createCoreTools({ agentDb: createPostgresClient(fakePool('agent', baseAgent)), db: auditOnly, recovery: { maxDbBytes: 1e12, budgetBytes: 1e12, pollTimeoutMs: 100, pollIntervalMs: 5, workerHeartbeatMaxMs: 1e12 }, imageConnections, readImage });
  const names = withAgent.map((t) => t.definition.name).sort();
  assert(
    names.join(',') ===
      'add_entity_alias,create_entity,describe_table,generate_image,get_entity,get_recent_messages,get_usage,list_entities,list_events,list_members,list_tables,merge_entities,read_image,rename_entity,run_sql',
    'all three core agent tools, both image tools, the entity read and correction tools, get_recent_messages, get_usage and list_members register with agentDb',
  );
  assert(
    withAgent.some((t) => t.definition.name === 'get_usage'),
    'get_usage is offered even though the agent role has no grant on llm_calls',
  );
  assert(
    withoutAgent.map((t) => t.definition.name).sort().join(',') ===
      'add_entity_alias,create_entity,generate_image,get_entity,get_recent_messages,get_usage,list_entities,list_events,list_members,merge_entities,read_image,rename_entity',
    'the entity, usage, current-chat and household-member tools are available even without an agent identity',
  );
}

if (failures > 0) {
  console.error(`\nagent schema verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nagent schema verification passed');
