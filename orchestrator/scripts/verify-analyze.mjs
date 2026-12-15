// Proves analyze_data's wiring without a real sandbox or Postgres:
//   - the SQL is forced into a bounded, read-only SELECT envelope,
//   - the sandbox receives only CSV text (never a connection string),
//   - artifacts are persisted with the user's scope and the chat id,
//   - a non-read statement is refused before the sandbox is called,
//   - the tool exists only when both the sandbox and the artifact store are configured.
//
// The fake sits at the pool and HTTP boundary, matching docs/verification.md. What this cannot
// prove — that Postgres itself rejects a write in the read-only transaction, and that the
// container really has no network — is proven by db/checks and python-sandbox/self_check.py.

import { createAnalyzeTool } from '../dist/tools/analyzeTool.js';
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
const CHAT = '22222222-2222-2222-2222-222222222222';

function fakePool(label, respond, events = []) {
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
          return respond(text, params, extended);
        },
        release() {},
      };
    },
  };
}

const readRows = async (text) => {
  if (text.includes('analysis_source')) {
    return {
      rows: [
        { month: 'Jul', spend: '420' },
        { month: 'Aug', spend: '512' },
      ],
      command: 'SELECT',
      rowCount: 2,
    };
  }
  return { rows: [], command: 'INSERT', rowCount: 1 };
};

const auditRows = async (text) => {
  if (text.includes('insert into python_runs')) {
    return { rows: [{ run_id: '55555555-5555-5555-5555-555555555555' }], command: 'INSERT', rowCount: 1 };
  }
  return { rows: [], command: 'INSERT', rowCount: 1 };
};

function makeTool({ python, artifacts = makeArtifacts() } = {}) {
  const events = [];
  const agent = createPostgresClient(fakePool('agent', readRows, events));
  const audit = createPostgresClient(fakePool('audit', auditRows, events));
  const tool = createAnalyzeTool({
    agentDb: agent,
    db: audit,
    python: python ?? makePython(),
    artifacts,
  });
  return { tool, events };
}

function makePython(overrides = {}) {
  const calls = [];
  return {
    configured: true,
    calls,
    async run(input) {
      calls.push(input);
      return {
        stdout: 'mean spend: 466',
        stderr: '',
        files: [
          {
            name: 'chart.vl.json',
            mimeType: 'application/json',
            base64: Buffer.from(JSON.stringify({ mark: 'bar', data: { values: [{ month: 'Jul', spend: 420 }] } })).toString('base64'),
          },
          {
            name: 'chart.svg',
            mimeType: 'image/svg+xml',
            base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
          },
          {
            name: 'detail.csv',
            mimeType: 'text/csv',
            base64: Buffer.from('month,spend\nJul,420\n').toString('base64'),
          },
        ],
        durationMs: 12,
        timedOut: false,
        exitCode: 0,
        ...overrides,
      };
    },
  };
}

function makeArtifacts() {
  const saved = [];
  let n = 0;
  return {
    saved,
    async save(input) {
      saved.push(input);
      n++;
      return { artifactId: `33333333-3333-3333-3333-33333333333${n}` };
    },
    async get() {
      return undefined;
    },
  };
}

// 1. Happy path: bounded read, CSV-only sandbox input, artifacts + chart fence.
{
  const artifacts = makeArtifacts();
  const python = makePython();
  const { tool, events } = makeTool({ python, artifacts });
  let result;
  await runWithCallContext(
    { taskId: CHAT, kind: 'chat', userId: ALICE, turnId: 'turn-1', chatId: CHAT },
    async () => {
      result = await tool.handler(
        { sql: 'select month, sum(amount) as spend from purchases group by 1', python: 'print(1)' },
        { userId: ALICE, db: {} },
      );
    },
  );

  assert(result.ok === true, 'a successful run reports ok');
  assert(result.stdout.includes('mean spend'), 'stdout reaches the model');
  assert(Array.isArray(result.files) && result.files.length === 3, 'all output files are persisted');
  assert(typeof result.chartFence === 'string' && result.chartFence.startsWith('```chart'), 'a .vl.json file becomes a chart fence');
  assert(result.files.some((f) => f.filename === 'chart.svg' && f.markdown.startsWith('![chart.svg](artifact://')), 'an image file gets markdown image syntax');
  assert(result.files.some((f) => f.filename === 'detail.csv' && f.markdown.startsWith('[detail.csv](artifact://')), 'a non-image file gets a plain link');

  const wrapped = events.find((e) => e.label === 'agent' && e.text.includes('analysis_source'));
  assert(wrapped !== undefined, 'the query is wrapped in the bounded envelope');
  assert(wrapped.text.includes('limit 5001'), 'the envelope caps rows at 5000 + 1');
  assert(wrapped.text.includes('select month, sum(amount) as spend from purchases group by 1'), 'the original statement is preserved inside the envelope');
  assert(events.some((e) => e.label === 'agent' && e.text === 'SET TRANSACTION READ ONLY'), 'the dataset read runs in a read-only transaction');

  assert(python.calls.length === 1, 'the sandbox is called exactly once');
  assert(python.calls[0].datasets['data.csv'].includes('month,spend'), 'the sandbox receives CSV, not a database connection');
  assert(!JSON.stringify(python.calls[0]).includes('postgres'), 'no connection string leaks into the sandbox request');

  assert(artifacts.saved.length === 3, 'every output artifact is saved through the store');
  assert(artifacts.saved.every((a) => a.userId === ALICE && a.chatId === CHAT), 'artifacts are scoped to the user and chat');

  const attempt = events.findIndex((e) => e.label === 'audit' && e.text.includes('insert into python_runs'));
  const outcome = events.findIndex((e) => e.label === 'audit' && e.text.includes('update python_runs'));
  assert(attempt !== -1, 'the run is recorded as attempted');
  assert(outcome > attempt, 'the outcome write happens after the attempt row');
}

// 2. A non-read statement never reaches the sandbox.
{
  const python = makePython();
  const { tool } = makeTool({ python });
  const result = await tool.handler({ sql: 'delete from purchases', python: 'print(1)' }, { userId: ALICE, db: {} });
  assert(typeof result.error === 'string' && result.error.startsWith('SQL failed:'), 'a mutation is refused as a SQL failure');
  assert(python.calls.length === 0, 'the sandbox is never called for a refused statement');
}

// 2b. A .vl.json that names a remote dataset is saved as a file but never becomes a chart fence,
//     because the frontend would reject it and only show an error.
{
  const python = makePython({
    files: [
      {
        name: 'remote.vl.json',
        mimeType: 'application/json',
        base64: Buffer.from(JSON.stringify({ mark: 'bar', data: { url: 'https://example.com/x.csv' } })).toString('base64'),
      },
    ],
  });
  const { tool } = makeTool({ python });
  const result = await tool.handler({ sql: 'select 1 as n', python: 'print(1)' }, { userId: ALICE, db: {} });
  assert(result.chartFence === undefined, 'a remote-data spec does not become a chart fence');
  assert(result.files.length === 1, 'the file is still available as an artifact');
}

// 3. A sandbox failure still returns stdout/stderr so the model can fix the program.
{
  const python = makePython({ exitCode: 1, stderr: 'NameError: x is not defined' });
  const { tool } = makeTool({ python });
  const result = await tool.handler({ sql: 'select 1 as n', python: 'print(x)' }, { userId: ALICE, db: {} });
  assert(result.ok === false, 'a failed program is reported as not ok');
  assert(result.stderr.includes('NameError'), 'stderr reaches the model');
  assert(typeof result.note === 'string' && result.note.includes('fix the code'), 'the model is told to iterate');
}

// 4. Registration is fail-closed: no sandbox or no artifact store means no tool.
{
  const imageConnections = { async resolveActive() { return undefined; } };
  const recovery = { maxDbBytes: 1e12, budgetBytes: 1e12, pollTimeoutMs: 100, pollIntervalMs: 5, workerHeartbeatMaxMs: 1e12 };
  const agent = createPostgresClient(fakePool('agent', readRows));
  const audit = createPostgresClient(fakePool('audit', auditRows));

  const withoutSandbox = createCoreTools({ agentDb: agent, db: audit, recovery, imageConnections });
  assert(!withoutSandbox.some((t) => t.definition.name === 'analyze_data'), 'no sandbox -> no analyze_data');

  const withSandbox = createCoreTools({
    agentDb: agent,
    db: audit,
    recovery,
    imageConnections,
    python: { configured: false, run: async () => { throw new Error('not called'); } },
    artifacts: makeArtifacts(),
  });
  assert(!withSandbox.some((t) => t.definition.name === 'analyze_data'), 'a sandbox that is not configured -> no analyze_data');

  const withBoth = createCoreTools({
    agentDb: agent,
    db: audit,
    recovery,
    imageConnections,
    python: makePython(),
    artifacts: makeArtifacts(),
  });
  assert(withBoth.some((t) => t.definition.name === 'analyze_data'), 'sandbox + artifact store -> analyze_data is registered');
}

if (failures > 0) {
  console.error(`\nanalyze_data verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nanalyze_data verification passed');
