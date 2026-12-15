// Proves Block B's run_sql wiring (docs/agent-sql.md): one statement goes through the extended
// protocol, the audit attempt is committed on the app connection BEFORE the statement runs and
// fails closed, unattended calls are forced read-only, results are row- and byte-capped, and the
// tool does not exist at all without an agent identity. Fakes sit at the pool boundary only; the
// real postgres.ts inTransaction (BEGIN / SET TRANSACTION READ ONLY / set_config / execute) is
// exercised. What this can NOT prove — that Postgres's Parse step actually rejects a multi
// statement, and the real RLS/grant boundary — is proven against the live database separately
// (db/checks/verify_agent_boundary.sql and the deployed run in docs/agent-sql.md).

import { createRunSqlTool } from '../dist/tools/runSqlTool.js';
import { createCoreTools } from '../dist/tools/coreTools.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { runWithCallContext } from '../dist/io/llm/callContext.js';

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

// A pg-shaped pool that records every query (with an `extended` flag) into a shared event log.
function createFakePool(label, respond, events = []) {
  return {
    events,
    async connect() {
      return {
        async query(sqlOrConfig, params) {
          const extended = typeof sqlOrConfig !== 'string';
          const text = extended ? sqlOrConfig.text : sqlOrConfig;
          events.push({ label, text, params, extended });
          if (['BEGIN', 'COMMIT', 'ROLLBACK', 'SET TRANSACTION READ ONLY'].includes(text)) return { rows: [] };
          if (text.includes('set_config')) return { rows: [] };
          if (/^(savepoint|rollback to savepoint|release savepoint|close )/.test(text)) return { rows: [] };
          return respond(text, params, extended);
        },
        release() {},
      };
    },
  };
}

const emptyRespond = async () => ({ rows: [] });
const readRespond = async (text, _params, extended) => {
  if (!extended) throw new Error(`expected an extended-protocol call, got: ${text}`);
  return { rows: [{ n: 1 }], command: 'SELECT', rowCount: 1 };
};

function makeTool(agentRespond, auditRespond = emptyRespond) {
  const events = [];
  const agentPool = createFakePool('agent', agentRespond, events);
  const auditPool = createFakePool('audit', auditRespond, events);
  const tool = createRunSqlTool({
    agentDb: createPostgresClient(agentPool),
    auditDb: createPostgresClient(auditPool),
    prepareCheckpoint: async () => ({ ok: true }),
  });
  return { tool, events };
}

const idx = (events, label, text) => events.findIndex((e) => e.label === label && e.text.includes(text));

// 1. Read path + audit lifecycle + attended (not read-only).
{
  const { tool, events } = makeTool(readRespond);
  const result = await tool.handler({ statement: 'select 1' }, { userId: ALICE, db: {} });
  assert(result.rows?.length === 1 && result.command === 'FETCH', 'read returns rows via the cursor');
  assert(events.some((e) => e.label === 'agent' && e.extended && e.text.includes('select 1')), 'the statement reaches the DB via the extended protocol');

  const attempt = idx(events, 'audit', 'insert into sql_audit');
  const exec = idx(events, 'agent', 'select 1');
  const outcome = idx(events, 'audit', 'update sql_audit');
  assert(attempt !== -1 && events[attempt].text.includes("'attempted'"), "attempt row is inserted with status 'attempted'");
  assert(exec !== -1 && events[exec].extended === true, 'the statement runs via the extended protocol');
  assert(attempt < exec && exec < outcome, 'order is: committed attempt -> execute -> outcome update');
  assert(events[outcome].params[0] === 'succeeded', "outcome is recorded as 'succeeded'");
  assert(!events.some((e) => e.label === 'agent' && e.text === 'SET TRANSACTION READ ONLY'), 'an attended (chat) call is not forced read-only');
}

// 2. Unattended (agent_routine) -> Postgres-enforced read-only transaction.
{
  const { tool, events } = makeTool(readRespond);
  await runWithCallContext({ taskId: 'job-1', kind: 'agent_routine', userId: ALICE }, () =>
    tool.handler({ statement: 'select 1' }, { userId: ALICE, db: {} }),
  );
  const ro = idx(events, 'agent', 'SET TRANSACTION READ ONLY');
  const begin = idx(events, 'agent', 'BEGIN');
  const cfg = idx(events, 'agent', 'set_config');
  assert(ro !== -1, 'an unattended call issues SET TRANSACTION READ ONLY');
  assert(begin < ro && ro < cfg, 'read-only is set right after BEGIN, before scoping');
  assert(events.some((e) => e.label === 'audit' && e.params?.includes(true)), 'the audit row marks the call unattended');
}

// 3. Fail closed: if the attempt row can't be written, nothing runs.
{
  const auditFail = async (text) => {
    if (text.includes('insert into sql_audit')) throw new Error('audit connection down');
    return { rows: [] };
  };
  const { tool, events } = makeTool(readRespond, auditFail);
  const result = await tool.handler({ statement: 'delete from notes where true' }, { userId: ALICE, db: {} });
  assert(typeof result.error === 'string' && /audit/.test(result.error), 'a failed attempt insert refuses the whole call');
  assert(!events.some((e) => e.label === 'agent' && e.extended), 'no statement is executed when the attempt cannot be recorded');
}

// 4. A multi-statement input is rejected by the extended protocol (simulated DB error here).
{
  const multi = async (text, _p, extended) => {
    if (extended && text.includes(';')) throw new Error('cannot insert multiple commands into a prepared statement');
    return { rows: [], command: 'SELECT', rowCount: 0 };
  };
  const { tool, events } = makeTool(multi);
  const result = await tool.handler({ statement: 'select 1; select 2' }, { userId: ALICE, db: {} });
  assert(/multiple commands/.test(result.error ?? ''), 'a multi-statement input surfaces the DB rejection');
  const outcome = events.filter((e) => e.label === 'audit' && e.text.includes('update sql_audit')).pop();
  assert(outcome?.params[0] === 'failed', "the failed statement is audited as 'failed'");
}

// 5. Audit outcome failure: the result still comes back; the committed attempt row remains.
{
  const outcomeFail = async (text) => {
    if (text.includes('update sql_audit')) throw new Error('audit update down');
    return { rows: [] };
  };
  const { tool, events } = makeTool(readRespond, outcomeFail);
  const result = await tool.handler({ statement: 'select 1' }, { userId: ALICE, db: {} });
  assert(result.rows?.length === 1, 'a failed outcome write does not swallow the statement result');
  assert(events.some((e) => e.label === 'audit' && e.text.includes('insert into sql_audit')), 'the attempt row was still written');
}

// 6. Row cap.
{
  const many = async (_t, _p, extended) => {
    if (!extended) throw new Error('unexpected non-extended agent call');
    const rows = Array.from({ length: 250 }, (_, i) => ({ i }));
    return { rows, command: 'SELECT', rowCount: rows.length };
  };
  const { tool } = makeTool(many);
  const result = await tool.handler({ statement: 'select * from big' }, { userId: ALICE, db: {} });
  assert(result.rows.length === 200 && result.truncated === true, 'rows are capped at 200 with a truncated flag');
}

// 7. Byte cap (drops rows to stay under the output byte ceiling).
{
  const wide = async (_t, _p, extended) => {
    if (!extended) throw new Error('unexpected non-extended agent call');
    const rows = Array.from({ length: 200 }, () => ({ v: 'x'.repeat(2000) }));
    return { rows, command: 'SELECT', rowCount: rows.length };
  };
  const { tool } = makeTool(wide);
  const result = await tool.handler({ statement: 'select big' }, { userId: ALICE, db: {} });
  assert(result.truncated === true && result.rows.length < 200, 'output is byte-capped by dropping rows');
  assert(JSON.stringify(result).length <= 60_000 + 2000, 'the returned payload is within the byte ceiling');
}

// 8. Fail closed on registration: no agent identity -> no run_sql tool at all.
{
  const auditOnly = createPostgresClient(createFakePool('audit', emptyRespond));
  const recovery = { maxDbBytes: 1e12, budgetBytes: 1e12, pollTimeoutMs: 100, pollIntervalMs: 5, workerHeartbeatMaxMs: 1e12 };
  const imageConnections = { async resolveActive() { return undefined; } };
  // The image tools are unconditional, so this block must supply their deps; none of them is
  // reached, which is the point of passing inert stubs.
  const readImage = {
    db: auditOnly,
    settings: { async get() { return undefined; }, async set() {} },
    chatStore: { async save() { return 'x'; }, async read() { throw new Error('none'); } },
    visionStore: { async save() { return 'x'; }, async read() { throw new Error('none'); } },
    visionModels: async () => [],
    llmForVisionModel: async () => { throw new Error('unused'); },
  };
  const withoutAgent = createCoreTools({ agentDb: undefined, db: auditOnly, recovery, imageConnections, readImage });
  assert(withoutAgent.every((tool) => tool.definition.name !== 'run_sql'), 'no agentDb -> no run_sql tool is registered');
  assert(withoutAgent.some((tool) => tool.definition.name === 'generate_image'), 'the image tool is present even without an agent identity');
  assert(withoutAgent.some((tool) => tool.definition.name === 'read_image'), 'read_image is present even without an agent identity');
  const withAgent = createCoreTools({ agentDb: createPostgresClient(createFakePool('agent', readRespond)), db: auditOnly, recovery, imageConnections, readImage });
  assert(
    withAgent.some((t) => t.definition.name === 'run_sql'),
    'with agentDb -> run_sql is registered',
  );
  assert(
    withAgent.some((t) => t.definition.name === 'get_usage'),
    'get_usage registers regardless of the agent identity — it reads llm_calls through the app client, not agent SQL',
  );
}

if (failures > 0) {
  console.error(`\nagent SQL verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nagent SQL verification passed');
