// Proves the tool-call usage path: logToolCall writes the identity, call context, outcome and
// latency the Usage page reads, and getToolUsageReport maps the aggregate rows into the wire shape
// for both a personal and a household subject. No real Postgres, no tool handler invoked.

import { logToolCall } from '../dist/io/toolUsageLog.js';
import { getToolUsageReport } from '../dist/io/toolUsage.js';
import { runWithCallContext } from '../dist/io/llm/callContext.js';
import { createPostgresClient } from '../dist/io/postgres.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const totalsRow = { calls: '10', ok_calls: '8', error_calls: '2', avg_latency_ms: '120.5', p95_latency_ms: '300.9' };
const toolRows = [
  { tool_name: 'deep_research', domain_id: 'web', calls: '4', ok_calls: '3', error_calls: '1', avg_latency_ms: '1500.4', p95_latency_ms: '2200' },
  { tool_name: 'web_search', domain_id: 'web', calls: '6', ok_calls: '5', error_calls: '1', avg_latency_ms: '400', p95_latency_ms: '700' },
];
const dayRows = [{ day: '2026-11-08', calls: '10', error_calls: '2' }];
const userRows = [{ user_id: 'u1', name: 'Alice', calls: '7', error_calls: '1', avg_latency_ms: '500' }];
const recentRows = [{
  call_id: 'c1',
  tool_name: 'deep_research',
  domain_id: 'web',
  kind: 'chat',
  task_id: 'chat-1',
  outcome: 'error',
  latency_ms: 600,
  error: 'Gemini grounding returned HTTP 429',
  created_at: new Date('2026-11-08T10:00:00.000Z'),
}];

function createFakePool() {
  const inserts = [];
  return {
    inserts,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('insert into tool_calls')) {
            inserts.push(params);
            return { rows: [] };
          }
          if (sql.includes('group by tool_name, domain_id')) return { rows: toolRows };
          if (sql.includes('to_char(date_trunc')) return { rows: dayRows };
          if (sql.includes('left join users u')) return { rows: userRows };
          if (sql.includes('order by created_at desc')) return { rows: recentRows };
          if (sql.includes('count(*)::text as calls') && sql.includes('from filtered')) return { rows: [totalsRow] };
          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// --- logToolCall carries identity, call context, outcome and latency ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const before = Date.now();
  await runWithCallContext({ taskId: 'chat-1', kind: 'chat', userId: 'u1', turnId: 'turn-1' }, () =>
    logToolCall(db, {
      userId: 'u1',
      toolName: 'deep_research',
      domainId: 'web',
      startedAt: before - 25,
      outcome: 'error',
      error: 'Gemini grounding returned HTTP 429',
    }),
  );

  assert(pool.inserts.length === 1, 'one tool_calls row is written');
  const [userId, toolName, domainId, kind, taskId, turnId, outcome, latencyMs, error] = pool.inserts[0];
  assert(userId === 'u1' && toolName === 'deep_research' && domainId === 'web', 'identity and tool are stored');
  assert(kind === 'chat' && taskId === 'chat-1' && turnId === 'turn-1', 'the ambient call context is stored with the call');
  assert(outcome === 'error' && error.includes('429'), 'the failure and its message are stored');
  assert(latencyMs >= 25, 'the measured latency is stored');
}

// --- a logging failure never fails the tool call it is describing ---
{
  const failingPool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          throw new Error('usage table is down');
        },
        release() {},
      };
    },
  };
  let threw = false;
  try {
    await logToolCall(createPostgresClient(failingPool), {
      userId: 'u1',
      toolName: 'web_search',
      domainId: 'web',
      startedAt: Date.now(),
      outcome: 'ok',
      error: null,
    });
  } catch {
    threw = true;
  }
  assert(!threw, 'a failed usage insert is swallowed rather than breaking the tool');
}

// --- a personal report maps the aggregates and omits the per-member table ---
{
  const pool = createFakePool();
  const report = await getToolUsageReport(createPostgresClient(pool), {
    subject: { kind: 'user', userId: 'u1' },
    days: 30,
    from: new Date('2026-10-09T00:00:00.000Z'),
    to: new Date('2026-11-08T00:00:00.000Z'),
    timezone: 'UTC',
  });
  assert(report.scope === 'user' && report.days === 30, 'the report echoes its scope and range');
  assert(report.totals.calls === 10 && report.totals.errorCalls === 2, 'totals map from the aggregate row');
  assert(report.totals.avgLatencyMs === 121 && report.totals.p95LatencyMs === 301, 'latencies are rounded to whole milliseconds');
  assert(report.byTool.length === 2 && report.byTool[0].toolName === 'deep_research', 'by-tool rows keep their order and identity');
  assert(report.byTool[0].avgLatencyMs === 1500, 'a per-tool average maps');
  assert(report.byDay[0].day === '2026-11-08', 'the per-day series maps');
  assert(report.byUser.length === 0, 'a personal report has no per-member table');
  assert(report.recent[0].callId === 'c1' && report.recent[0].createdAt === '2026-11-08T10:00:00.000Z', 'the recent-call list maps and ISO-normalizes its timestamp');
}

// --- a household report includes the per-member table ---
{
  const pool = createFakePool();
  const report = await getToolUsageReport(createPostgresClient(pool), {
    subject: { kind: 'household' },
    days: null,
    from: new Date('1970-01-01T00:00:00.000Z'),
    to: new Date('2026-11-08T00:00:00.000Z'),
    timezone: 'UTC',
  });
  assert(report.scope === 'household' && report.days === null, 'the household report echoes its scope');
  assert(report.byUser.length === 1 && report.byUser[0].name === 'Alice', 'the per-member table maps');
}
