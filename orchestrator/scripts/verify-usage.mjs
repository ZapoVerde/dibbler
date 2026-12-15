// Proves the Usage read model: buildUsageReport/getUsageReport ask llm_calls the right questions,
// scope every query to the caller (or deliberately to nobody, for an admin's household view), fill
// a missing kind with a real zero row instead of dropping it, and map Postgres' numeric-as-string
// sums back to numbers. The fake pool is shaped like pg.Pool and only imitates the query shapes
// io/usage.ts issues — no real database, no live provider.

import { createPostgresClient } from '../dist/io/postgres.js';
import { getUsageReport } from '../dist/io/usage.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const totalsRow = {
  calls: '3',
  ok_calls: '2',
  failed_calls: '1',
  prompt_tokens: '300',
  cached_input_tokens: '120',
  cache_write_tokens: '10',
  completion_tokens: '90',
  reasoning_tokens: '20',
  total_tokens: '390',
  cost_usd: '0.042000',
  cost_reported_calls: '2',
};

function createFakePool() {
  const seen = [];
  return {
    seen,
    async connect() {
      return {
        async query(sql, params = []) {
          seen.push({ sql, params });
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };

          // Recent calls join chat/job titles and end with the created_at order.
          if (sql.includes('order by c.created_at desc')) {
            return {
              rows: [
                {
                  call_id: 'call-1',
                  kind: 'chat',
                  task_id: 'chat-1',
                  task_label: 'Groceries',
                  outcome: 'ok',
                  model: 'deepseek-v4',
                  connection_name: 'DeepSeek',
                  prompt_tokens: 100,
                  cached_input_tokens: 70,
                  cache_write_tokens: 5,
                  completion_tokens: 40,
                  reasoning_tokens: 12,
                  total_tokens: 140,
                  cost_usd: '0.004200',
                  created_at: '2026-11-04T01:00:00.000Z',
                },
              ],
            };
          }
          if (sql.includes('date_trunc')) {
            return {
              rows: [
                { day: '2026-11-03', kind: 'chat', ...totalsRow },
                { day: '2026-11-04', kind: 'system', ...totalsRow },
              ],
            };
          }
          // Per-member breakdown, household scope only. Matched before the model group because
          // both contain a group by.
          if (sql.includes('group by c.user_id')) {
            return {
              rows: [
                { user_id: 'user-1', name: 'Dana', ...totalsRow },
                { user_id: 'user-2', name: 'Alex', ...totalsRow },
              ],
            };
          }
          if (sql.includes('group by c.model')) {
            return {
              rows: [
                { model: 'deepseek-v4', connection_name: 'DeepSeek', ...totalsRow },
                { model: null, connection_name: null, ...totalsRow },
              ],
            };
          }
          if (sql.includes('group by c.kind')) {
            return {
              rows: [
                { kind: 'chat', ...totalsRow },
                { kind: 'system', ...totalsRow },
              ],
            };
          }
          if (sql.includes('count(*)::text as calls')) return { rows: [totalsRow] };
          throw new Error(`fake pool: unhandled usage query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const from = new Date('2026-10-06T00:00:00.000Z');
const to = new Date('2026-11-04T00:00:00.000Z');
const pool = createFakePool();
const db = createPostgresClient(pool);

const report = await getUsageReport(db, {
  subject: { kind: 'user', userId: 'user-1' },
  days: 30,
  from,
  to,
  timezone: 'Australia/Perth',
  kind: 'chat',
});

assert(report.totals.calls === 3 && report.totals.okCalls === 2 && report.totals.failedCalls === 1, 'call counts map from text to numbers');
assert(report.totals.promptTokens === 300 && report.totals.cachedInputTokens === 120 && report.totals.cacheWriteTokens === 10, 'input/cache sums survive the numeric-as-string round-trip');
assert(report.totals.completionTokens === 90 && report.totals.reasoningTokens === 20 && report.totals.totalTokens === 390, 'output/reasoning sums survive the round-trip');
assert(report.totals.costUsd === 0.042 && report.totals.costReportedCalls === 2, 'reported cost and its coverage count are kept separate');
assert(report.kind === 'chat' && report.days === 30, 'the requested kind and range are echoed in the report');

assert(report.byKind.length === 3, 'all three kinds are present even when the query only returned rows for two');
const agent = report.byKind.find((row) => row.kind === 'agent_routine');
assert(agent && agent.calls === 0 && agent.totalTokens === 0, 'a missing kind is a real zero row, not a dropped dimension');
assert(report.byKind.find((row) => row.kind === 'chat')?.calls === 3, 'the present kind keeps its aggregate');

assert(report.byModel.length === 2, 'one row per model/connection pair');
assert(report.byModel[0].model === 'deepseek-v4' && report.byModel[0].connectionName === 'DeepSeek', 'model and connection snapshot are mapped');
assert(report.byModel[1].model === null, 'a pre-0078 row is reported as unattributed rather than guessed');

assert(report.byDay[0].day === '2026-11-03' && report.byDay[1].kind === 'system', 'daily rows keep both the day and the kind');
assert(report.recent[0].taskLabel === 'Groceries' && report.recent[0].costUsd === 0.0042, 'recent calls carry the joined task label and numeric cost');
assert(report.recent[0].createdAt === '2026-11-04T01:00:00.000Z', 'recent timestamps are normalized to ISO');

assert(report.scope === 'user', 'a personal report echoes scope "user"');
assert(report.byUser.length === 0, 'a personal report does not repeat itself as a per-member row');

const scoped = pool.seen.filter((entry) => entry.sql.includes('from llm_calls c'));
assert(scoped.length === 5, 'the report issues exactly five reads (totals, kinds, models, days, recent)');
assert(scoped.every((entry) => entry.params[0] === 'user-1'), 'every read is scoped to the authenticated caller');
assert(scoped.every((entry) => entry.params[3] === 'chat'), 'every read carries the selected kind filter');
assert(
  pool.seen.some((entry) => entry.sql.includes('timezone($5') && entry.params[4] === 'Australia/Perth'),
  'the daily series buckets in the household timezone, not UTC',
);
assert(
  pool.seen.some((entry) => entry.sql.includes("c.kind = 'agent_routine'")),
  'the recent-calls join only reaches a scheduled job for an agent_routine row',
);

// --- Household scope: the same report with no user filter, plus a per-member split ---
const householdPool = createFakePool();
const household = await getUsageReport(createPostgresClient(householdPool), {
  subject: { kind: 'household' },
  days: 30,
  from,
  to,
  timezone: 'Australia/Perth',
});

assert(household.scope === 'household', 'a household report echoes scope "household"');
const householdReads = householdPool.seen.filter((entry) => entry.sql.includes('from llm_calls c'));
assert(
  householdReads.every((entry) => entry.params[0] === null),
  'every household read passes a null user filter — the union decides this, not a caller argument',
);
assert(
  householdReads.length === 6,
  'a household report issues one extra read (the per-member breakdown) and no more',
);
assert(
  householdPool.seen.some((entry) => entry.sql.includes('group by c.user_id')),
  'the per-member breakdown groups by user_id and joins users for the name',
);
assert(household.byUser.length === 2 && household.byUser[0].name === 'Dana', 'the per-member rows carry the joined user name');
assert(household.byUser[0].totalTokens === 390 && household.byUser[1].calls === 3, 'per-member rows are full totals, not just token counts');

// --- get_usage: the tool that replaces a grant on llm_calls ---
// Its handler runs inside the transaction loop.ts already opened, so it takes a DbSession. Here the
// session is a fake that answers the same five queries and records the user filter it was given.
{
  const { createGetUsageTool } = await import('../dist/tools/getUsageTool.js');
  const sessionPool = createFakePool();
  const session = {
    query: async (sql, params) => {
      const client = await sessionPool.connect();
      const result = await client.query(sql, params);
      return result.rows;
    },
    execute: async () => ({ rows: [], rowCount: 0 }),
  };
  // isAdminIn reads the effective flag through the same session; answer it from a set so the
  // household branch can be proven allowed for one caller and refused for another. `open` models
  // the "nobody is flagged yet" state, where the real query answers true for everyone.
  const realQuery = session.query;
  const flagged = new Set(['admin-1']);
  const adminState = { open: false };
  session.query = async (sql, params) => {
    if (sql.includes('as is_admin')) {
      return [{ is_admin: adminState.open || flagged.has(params[0]) }];
    }
    return realQuery(sql, params);
  };

  const tool = createGetUsageTool({ timezone: async () => 'Australia/Perth' });
  assert(tool.definition.name === 'get_usage', 'the tool is registered under the name the model sees');
  assert(
    tool.definition.parameters.additionalProperties === false,
    'the tool rejects unknown arguments rather than ignoring them',
  );
  assert(
    !('user_id' in tool.definition.parameters.properties),
    'there is no user_id argument — the caller comes from ctx, never the prompt',
  );

  const own = await tool.handler({ days: 7 }, { userId: 'user-1', db: session });
  assert(own.scope === 'user' && own.totals.calls === 3, 'a personal request reports the caller\'s own aggregates');
  assert(own.recent === undefined, 'the tool never returns the recent-call list (and its chat titles)');
  assert(own.byUser === undefined, 'a personal tool result carries no per-member breakdown');

  const ownReads = sessionPool.seen.filter((entry) => entry.sql.includes('from llm_calls c'));
  assert(
    ownReads.every((entry) => entry.params[0] === 'user-1'),
    'the tool scopes every read to ctx.userId',
  );

  const refused = await tool.handler({ scope: 'household' }, { userId: 'user-2', db: session });
  assert(
    typeof refused.error === 'string' && refused.error.includes('flagged'),
    'an unflagged member asking for household scope gets an error, not a silently narrowed report',
  );

  const allowed = await tool.handler({ scope: 'household', days: 'all' }, { userId: 'admin-1', db: session });
  assert(allowed.scope === 'household' && allowed.days === null, 'a flagged member can ask for household scope, and "all" means all time');
  assert(Array.isArray(allowed.byUser) && allowed.byUser.length === 2, 'the household result includes the per-member breakdown');
  assert(allowed.recent === undefined, 'even the household result omits raw calls and their task titles');

  // Open mode: nobody flagged, so the same call from the same ordinary member now succeeds.
  adminState.open = true;
  const open = await tool.handler({ scope: 'household' }, { userId: 'user-2', db: session });
  assert(
    open.scope === 'household',
    'with nobody flagged, any member can ask for household scope (open until configured)',
  );
  adminState.open = false;

  const badDays = await tool.handler({ days: 0 }, { userId: 'user-1', db: session });
  assert(typeof badDays.error === 'string', 'an out-of-range day count is rejected with a message the model can act on');

  const badKind = await tool.handler({ kind: 'everything' }, { userId: 'user-1', db: session });
  assert(typeof badKind.error === 'string', 'an unknown kind is rejected rather than silently ignored');

  const badScope = await tool.handler({ scope: 'everyone' }, { userId: 'admin-1', db: session });
  assert(typeof badScope.error === 'string', 'an unknown scope is rejected rather than defaulting to the wider one');
}

if (process.exitCode === 1) {
  console.error('\nusage verification FAILED');
} else {
  console.log('\nusage verification passed');
}
