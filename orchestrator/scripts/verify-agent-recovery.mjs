// Proves Block D's orchestrator half (docs/agent-sql.md): prepareMutationCheckpoint refuses on
// every non-ready path (db too large, over budget, worker down, failed, expired, timeout,
// ambiguous ready row) and only returns ok on a durably-ready checkpoint; and run_sql honours the
// refusal (never executes the mutation) while reads skip the gate entirely. Fakes sit at the pool
// boundary; the real recoveryCheckpoints.ts and runSqlTool.ts logic is exercised. The worker's
// own failure cases are proven against the live stack by the deployment's recovery-worker check.

import { prepareMutationCheckpoint } from '../dist/io/recoveryCheckpoints.js';
import { createRunSqlTool } from '../dist/tools/runSqlTool.js';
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
const recent = () => new Date().toISOString();

// A pg-shaped pool answering exactly the queries the recovery protocol / audit issue.
function appPool(state, events = []) {
  return {
    async connect() {
      return {
        async query(sqlOrConfig, params = []) {
          const extended = typeof sqlOrConfig !== 'string';
          const text = extended ? sqlOrConfig.text : sqlOrConfig;
          events.push({ label: 'app', text, params, extended });
          if (CONTROL.includes(text) || text.includes('set_config')) return { rows: [] };
          if (text.includes('pg_database_size')) return { rows: [{ size: String(state.dbSize ?? 12_000_000) }] };
          if (text.includes('sum(bytes)')) return { rows: [{ bytes: String(state.usage ?? 0) }] };
          if (text.includes('max(last_seen_at)')) return { rows: [{ seen: state.heartbeat ?? recent() }] };
          if (text.startsWith('insert into recovery_checkpoints')) return { rows: [] };
          if (text.startsWith('select status, bytes')) return { rows: state.checkpoint ? [state.checkpoint] : [] };
          if (text.includes('update recovery_checkpoints')) return { rows: [] };
          if (text.includes('sql_audit')) return { rows: [] };
          throw new Error(`unexpected app query: ${text}`);
        },
        release() {},
      };
    },
  };
}

const CFG = { maxDbBytes: 100_000_000, budgetBytes: 5_000, pollTimeoutMs: 40, pollIntervalMs: 5, workerHeartbeatMaxMs: 1_000 };

async function prep(state) {
  const events = [];
  const db = createPostgresClient(appPool(state, events));
  const result = await prepareMutationCheckpoint(db, CFG, { sqlAuditId: 'audit-1', userId: ALICE });
  return { result, events };
}

// 1. ready checkpoint -> ok, and a request was inserted first.
{
  const { result, events } = await prep({ checkpoint: { status: 'ready', bytes: '4096', sha256: 'abc', object_key: 'x.dump.age', error: null } });
  assert(result.ok === true, 'a durably-ready checkpoint returns ok');
  assert(events.some((e) => e.text.startsWith('insert into recovery_checkpoints')), 'a request row is inserted before polling');
}

// 2. terminal failed / expired -> refused.
for (const status of ['failed', 'expired']) {
  const { result } = await prep({ checkpoint: { status, bytes: null, sha256: null, object_key: null, error: 'boom' } });
  assert(result.ok === false && result.error.includes(status), `a ${status} checkpoint refuses the mutation`);
}

// 3. timeout (stays requested) -> refused, never ok.
{
  const { result } = await prep({ checkpoint: { status: 'requested', bytes: null, sha256: null, object_key: null, error: null } });
  assert(result.ok === false && result.error.includes('timeout'), 'a checkpoint that never becomes ready times out and refuses');
}

// 4. ambiguous ready (missing sha256) -> refused.
{
  const { result } = await prep({ checkpoint: { status: 'ready', bytes: '4096', sha256: null, object_key: 'x', error: null } });
  assert(result.ok === false && result.error.includes('ambiguous'), 'a ready row without sha256 is ambiguous and refuses');
}

// 5. admission: db too large, over budget, worker down -> refused, and no request inserted.
{
  const big = await prep({ dbSize: 200_000_000, checkpoint: { status: 'ready', bytes: '1', sha256: 'a', object_key: 'x', error: null } });
  assert(big.result.ok === false && big.result.error.includes('db_too_large'), 'db over the hard limit refuses');
  assert(!big.events.some((e) => e.text.startsWith('insert into recovery_checkpoints')), 'no checkpoint is requested when the db is too large');

  const over = await prep({ usage: 9_999, checkpoint: { status: 'ready', bytes: '1', sha256: 'a', object_key: 'x', error: null } });
  assert(over.result.ok === false && over.result.error.includes('over_budget'), 'usage over the budget refuses');

  const down = await prep({ heartbeat: new Date(Date.now() - 60_000).toISOString(), checkpoint: { status: 'ready', bytes: '1', sha256: 'a', object_key: 'x', error: null } });
  assert(down.result.ok === false && down.result.error.includes('worker_down'), 'a stale worker heartbeat refuses');
}

// 6. run_sql honours a refusal: the mutation is never executed and the audit is marked failed.
function agentPool(events = []) {
  return {
    async connect() {
      return {
        async query(sqlOrConfig, params = []) {
          const extended = typeof sqlOrConfig !== 'string';
          const text = extended ? sqlOrConfig.text : sqlOrConfig;
          events.push({ label: 'agent', text, params, extended });
          if (CONTROL.includes(text) || text.includes('set_config')) return { rows: [] };
          if (/^(savepoint|rollback to savepoint|release savepoint|close )/.test(text)) return { rows: [] };
          if (extended && text.startsWith('fetch')) return { rows: [], command: 'FETCH', rowCount: 0 };
          if (extended && text.startsWith('declare')) return { rows: [], command: 'DECLARE CURSOR', rowCount: 0 };
          if (extended) return { rows: [], command: 'UPDATE', rowCount: 0 };
          throw new Error(`unexpected agent query: ${text}`);
        },
        release() {},
      };
    },
  };
}

async function runTool(statement, prepareCheckpoint) {
  const events = [];
  const tool = createRunSqlTool({
    agentDb: createPostgresClient(agentPool(events)),
    auditDb: createPostgresClient(appPool({ checkpoint: { status: 'ready', bytes: '1', sha256: 'a', object_key: 'x', error: null } }, events)),
    prepareCheckpoint,
  });
  const result = await tool.handler({ statement }, { userId: ALICE, db: {} });
  return { result, events };
}

{
  const { result, events } = await runTool('update notes set title = title where false', async () => ({ ok: false, error: 'writes disabled: recovery over_budget' }));
  assert(/writes disabled/.test(result.error ?? ''), 'a refused mutation returns the refusal error');
  assert(!events.some((e) => e.label === 'agent' && e.extended), 'a refused mutation never reaches the agent connection');
  const outcome = events.filter((e) => e.label === 'app' && e.text.includes('update sql_audit')).pop();
  assert(outcome?.params?.[0] === 'failed', 'a refused mutation is audited as failed');
}

// 7. run_sql runs the mutation when the checkpoint is ok, and never calls prepareCheckpoint for reads.
{
  let calls = 0;
  const { result, events } = await runTool('update notes set title = title where false', async () => {
    calls++;
    return { ok: true };
  });
  assert(calls === 1 && result.command === 'UPDATE', 'an ok checkpoint lets the mutation run');
  assert(events.some((e) => e.label === 'agent' && e.extended), 'the mutation reaches the agent connection');

  let readCalls = 0;
  const read = await runTool('select 1', async () => {
    readCalls++;
    return { ok: true };
  });
  assert(readCalls === 0 && read.result.command === 'FETCH', 'a read skips the checkpoint gate entirely');
}

if (failures > 0) {
  console.error(`\nagent recovery verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nagent recovery verification passed');
