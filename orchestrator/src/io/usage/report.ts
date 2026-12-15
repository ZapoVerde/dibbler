/**
 * @file orchestrator/src/io/usage/report.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — read-only aggregation over llm_calls for the Usage tab
 * @description
 * The one reader behind GET /v1/usage and the get_usage tool. It never writes and never reaches a
 * provider: every figure here is a sum over rows llmGate.ts already wrote. `llm_calls` is
 * deliberately RLS-exempt (0035, extended by 0078), so this module applies the scope filter itself.
 *
 * Scope is an explicit union, not a nullable userId:
 *   { kind: 'user', userId }  exactly one member's calls — what every non-admin gets, and what an
 *                             admin gets on the "Me" tab
 *   { kind: 'household' }     every member's calls — an admin-only view; the caller is responsible
 *                             for having checked users.is_admin first (server/usageServer.ts,
 *                             tools/getUsageTool.ts). Passing household here does not re-check.
 * The SQL renders the union into one nullable parameter so there is a single WHERE shape, but the
 * branch that omits the user filter is typed and named rather than implied by a null. The two
 * chat/job title joins repeat `user_id` so a guessed task id can never read another member's title.
 *
 * One report answers the whole page: totals, a by-kind breakdown for the summary, a by-model
 * breakdown for "what did switching cost", a per-user breakdown for the admin view, a per-day
 * series for the chart, and a recent-call list. A kind filter narrows every one of those
 * dimensions, so the same endpoint serves both the summary tab and each per-kind tab.
 *
 * Token buckets are deliberately kept separate rather than folded into one total:
 *   prompt_tokens      total input as the provider reports it (cached included for OpenAI-shaped
 *                      usage; Anthropic's adapter adds cache read/write back in)
 *   cached_input_*     input served from cache (a subset for OpenAI, an extra bucket for Anthropic)
 *   cache_write_*      input written to cache
 *   completion_tokens  output as reported (reasoning-inclusive when the provider folds it in)
 *   reasoning_tokens   output the provider reports separately as reasoning
 * Null means "not reported", never zero. Cost is likewise the amount the provider actually
 * reported; the page shows how many calls that covers.
 *
 * The aggregation moved verbatim out of io/usage.ts when that file outgrew the §10 budget; the
 * façade at io/usage.ts re-exports these two functions, so callers never learned where they went.
 *
 * @api-declaration
 * buildUsageReport(session, opts) -> UsageReport — the aggregation inside a caller-owned
 *   transaction
 * getUsageReport(db, opts) -> UsageReport — the same aggregation, opening the transaction
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from '../postgres.js';
import {
  USAGE_KINDS,
  type RawCallRow,
  type RawDayRow,
  type RawKindRow,
  type RawModelRow,
  type RawTotals,
  type RawUserRow,
  type UsageReport,
  type UsageReportOptions,
  type UsageScope,
} from './types.js';
import { emptyKind, toCall, toTotals } from './model.js';

const TOKEN_SUMS = `
  coalesce(sum(c.prompt_tokens), 0)::text as prompt_tokens,
  coalesce(sum(c.cached_input_tokens), 0)::text as cached_input_tokens,
  coalesce(sum(c.cache_write_tokens), 0)::text as cache_write_tokens,
  coalesce(sum(c.completion_tokens), 0)::text as completion_tokens,
  coalesce(sum(c.reasoning_tokens), 0)::text as reasoning_tokens,
  coalesce(sum(c.total_tokens), 0)::text as total_tokens,
  coalesce(sum(c.cost_usd), 0)::text as cost_usd,
  count(*) filter (where c.cost_usd is not null)::text as cost_reported_calls
`;

const CALL_COUNTS = `
  count(*)::text as calls,
  count(*) filter (where c.outcome = 'ok')::text as ok_calls,
  count(*) filter (where c.outcome <> 'ok')::text as failed_calls
`;

/** The shared WHERE for every read. `$1` is the user filter: a uuid in the user branch, null in
 *  the deployment branch, where the predicate short-circuits. Keeping one WHERE shape means a scope
 *  can never be applied to four of the five reads and forgotten on the fifth — and the null always
 *  comes from `subject`, which is a typed union, never from a caller-supplied parameter.
 *
 *  `$2`/`$3` are `from`/`to` as ISO strings and `$4` is the kind, unchanged from before scope
 *  existed, so the parameter positions the verification scripts assert on still line up. */
const SCOPE_WHERE = `
  ($1::uuid is null or c.user_id = $1::uuid)
  and c.created_at >= $2
  and c.created_at < $3
  and ($4::text is null or c.kind = $4)
`;

/** The aggregation, inside a caller-owned transaction. Split out from getUsageReport so a tool
 *  handler — which loop.ts already runs inside withUserScope — can use it without opening a second
 *  pooled connection inside the first. */
export async function buildUsageReport(session: DbSession, opts: UsageReportOptions): Promise<UsageReport> {
  const kind = opts.kind ?? null;
  const scope: UsageScope = opts.subject.kind;
  const userId = opts.subject.kind === 'user' ? opts.subject.userId : null;
  const baseParams = [userId, opts.from.toISOString(), opts.to.toISOString(), kind];
  const where = SCOPE_WHERE;

  const totalsRows = await session.query<RawTotals>(
    `select ${CALL_COUNTS}, ${TOKEN_SUMS} from llm_calls c where ${where}`,
    baseParams,
  );
  const kindRows = await session.query<RawKindRow>(
    `select c.kind, ${CALL_COUNTS}, ${TOKEN_SUMS}
     from llm_calls c where ${where}
     group by c.kind`,
    baseParams,
  );
  const modelRows = await session.query<RawModelRow>(
    `select c.model, c.connection_name, ${CALL_COUNTS}, ${TOKEN_SUMS}
     from llm_calls c where ${where}
     group by c.model, c.connection_name
     order by sum(c.total_tokens) desc nulls last, count(*) desc`,
    baseParams,
  );
  // Only an install report splits spend by member; a personal one would be a single row repeating
  // the totals. The name join is a plain FK lookup, not RLS — `users` is exempt and llm_calls is
  // already filtered to household scope for this branch.
  const userRows = scope === 'household'
    ? await session.query<RawUserRow>(
        `select c.user_id::text, u.name, ${CALL_COUNTS}, ${TOKEN_SUMS}
         from llm_calls c
         left join users u on u.user_id = c.user_id
         where ${where}
         group by c.user_id, u.name
         order by sum(c.total_tokens) desc nulls last, count(*) desc`,
        baseParams,
      )
    : [];
  const dayRows = await session.query<RawDayRow>(
    `select to_char(date_trunc('day', timezone($5, c.created_at)), 'YYYY-MM-DD') as day,
            c.kind, ${CALL_COUNTS}, ${TOKEN_SUMS}
     from llm_calls c where ${where}
     group by 1, 2
     order by 1 asc`,
    [...baseParams, opts.timezone],
  );
  const recentLimit = Math.min(Math.max(opts.recentLimit ?? 50, 1), 200);
  const recentRows = await session.query<RawCallRow>(
    `select c.call_id::text, c.kind, c.task_id, c.outcome, c.model, c.connection_name,
            c.prompt_tokens, c.cached_input_tokens, c.cache_write_tokens,
            c.completion_tokens, c.reasoning_tokens, c.total_tokens, c.cost_usd,
            c.created_at,
            coalesce(ch.title, sj.title, c.task_id) as task_label
     from llm_calls c
     left join chat_sessions ch
       on ch.chat_id::text = c.task_id and ch.user_id = c.user_id
     left join scheduled_jobs sj
       on sj.job_id::text = c.task_id and sj.user_id = c.user_id and c.kind = 'agent_routine'
     where ${where}
     order by c.created_at desc
     limit $5`,
    [...baseParams, recentLimit],
  );

  const kindMap = new Map(kindRows.map((row) => [row.kind, { ...toTotals(row), kind: row.kind }]));
  return {
    days: opts.days,
    from: opts.from.toISOString(),
    to: opts.to.toISOString(),
    timezone: opts.timezone,
    kind,
    scope,
    totals: toTotals(totalsRows[0]!),
    byKind: USAGE_KINDS.map((value) => kindMap.get(value) ?? emptyKind(value)),
    byModel: modelRows.map((row) => ({
      ...toTotals(row),
      model: row.model,
      connectionName: row.connection_name,
    })),
    byUser: userRows.map((row) => ({ ...toTotals(row), userId: row.user_id, name: row.name })),
    byDay: dayRows.map((row) => ({ ...toTotals(row), day: row.day, kind: row.kind })),
    recent: recentRows.map(toCall),
  };
}

/** Aggregate gated LLM calls for one member or the whole household. `kind` narrows every
 *  dimension; omit it for the summary. `from` is inclusive and `to` exclusive, matching how the
 *  server computes a day range. This wrapper opens the transaction; buildUsageReport is the body. */
export async function getUsageReport(
  db: PostgresClient,
  opts: UsageReportOptions,
): Promise<UsageReport> {
  return db.withSystemScope((session) => buildUsageReport(session, opts));
}
