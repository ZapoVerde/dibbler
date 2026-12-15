/**
 * @file orchestrator/src/io/toolUsage.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — read-only aggregation over tool_calls for the Usage tab
 * @description
 * The read side of the Usage page's Tools tab: counts, errors, average and p95 latency by tool,
 * by day, and — for an admin's household view — by member, plus the most recent calls. Every
 * figure is a sum over rows io/toolUsageLog.ts already wrote; this module never calls a tool.
 *
 * tool_calls is RLS-exempt (0110), same as llm_calls, so this applies the scope filter explicitly:
 * one member's rows, or every member's. The deployment branch trusts its caller to have checked
 * users.is_admin (server/usageServer.ts) — passing it here does not re-check.
 *
 * No arguments, results, or error bodies beyond the message are stored, so this report can never
 * leak household content; it answers "which tools ran, how often, how slow, and did they fail".
 *
 * @api-declaration
 * ToolUsageTotals, ToolUsageToolRow, ToolUsageDayRow, ToolUsageUserRow, ToolUsageCallRow,
 * ToolUsageReport, ToolUsageOptions
 * getToolUsageReport(db, opts) — aggregate tool_calls over [from, to) for one user or household.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from './postgres.js';
import type { UsageSubject } from './usage.js';

export interface ToolUsageTotals {
  calls: number;
  okCalls: number;
  errorCalls: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
}

export interface ToolUsageToolRow extends ToolUsageTotals {
  toolName: string;
  domainId: string | null;
}

export interface ToolUsageDayRow {
  day: string;
  calls: number;
  errorCalls: number;
}

export interface ToolUsageUserRow {
  userId: string;
  name: string | null;
  calls: number;
  errorCalls: number;
  avgLatencyMs: number;
}

export interface ToolUsageCallRow {
  callId: string;
  toolName: string;
  domainId: string | null;
  kind: 'chat' | 'agent_routine' | 'system';
  taskId: string;
  outcome: 'ok' | 'error';
  latencyMs: number;
  error: string | null;
  createdAt: string;
}

export interface ToolUsageReport {
  days: number | null;
  from: string;
  to: string;
  timezone: string;
  scope: 'user' | 'household';
  totals: ToolUsageTotals;
  byTool: ToolUsageToolRow[];
  byDay: ToolUsageDayRow[];
  byUser: ToolUsageUserRow[];
  recent: ToolUsageCallRow[];
}

export interface ToolUsageOptions {
  subject: UsageSubject;
  days: number | null;
  from: Date;
  to: Date;
  timezone: string;
  recentLimit?: number;
}

function num(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

interface RawTotals {
  calls: string;
  ok_calls: string;
  error_calls: string;
  avg_latency_ms: string;
  p95_latency_ms: string;
}

function toTotals(row: RawTotals | undefined): ToolUsageTotals {
  return {
    calls: num(row?.calls),
    okCalls: num(row?.ok_calls),
    errorCalls: num(row?.error_calls),
    avgLatencyMs: Math.round(num(row?.avg_latency_ms)),
    p95LatencyMs: Math.round(num(row?.p95_latency_ms)),
  };
}

const FILTERED = `
  with filtered as (
    select *
    from tool_calls
    where created_at >= $1 and created_at < $2
      and ($3::uuid is null or user_id = $3)
  )
`;

export async function getToolUsageReport(
  db: PostgresClient,
  opts: ToolUsageOptions,
): Promise<ToolUsageReport> {
  const userId = opts.subject.kind === 'user' ? opts.subject.userId : null;
  const filterParams = [opts.from, opts.to, userId];
  const recentLimit = opts.recentLimit ?? 50;

  return db.withSystemScope(async (session) => {
    const totalsRows = await session.query<RawTotals>(
      `${FILTERED}
       select count(*)::text as calls,
              count(*) filter (where outcome = 'ok')::text as ok_calls,
              count(*) filter (where outcome = 'error')::text as error_calls,
              coalesce(avg(latency_ms), 0)::text as avg_latency_ms,
              coalesce(percentile_cont(0.95) within group (order by latency_ms), 0)::text as p95_latency_ms
       from filtered`,
      filterParams,
    );

    const toolRows = await session.query<RawTotals & { tool_name: string; domain_id: string | null }>(
      `${FILTERED}
       select tool_name,
              domain_id,
              count(*)::text as calls,
              count(*) filter (where outcome = 'ok')::text as ok_calls,
              count(*) filter (where outcome = 'error')::text as error_calls,
              coalesce(avg(latency_ms), 0)::text as avg_latency_ms,
              coalesce(percentile_cont(0.95) within group (order by latency_ms), 0)::text as p95_latency_ms
       from filtered
       group by tool_name, domain_id
       order by count(*) desc, tool_name`,
      filterParams,
    );

    const dayRows = await session.query<{ day: string; calls: string; error_calls: string }>(
      `${FILTERED}
       select to_char(date_trunc('day', created_at at time zone $4), 'YYYY-MM-DD') as day,
              count(*)::text as calls,
              count(*) filter (where outcome = 'error')::text as error_calls
       from filtered
       group by 1
       order by 1`,
      [...filterParams, opts.timezone],
    );

    const userRows = opts.subject.kind === 'household'
      ? await session.query<{ user_id: string; name: string | null; calls: string; error_calls: string; avg_latency_ms: string }>(
          `${FILTERED}
           select f.user_id,
                  u.name,
                  count(*)::text as calls,
                  count(*) filter (where f.outcome = 'error')::text as error_calls,
                  coalesce(avg(f.latency_ms), 0)::text as avg_latency_ms
           from filtered f
           left join users u using (user_id)
           group by f.user_id, u.name
           order by count(*) desc`,
          filterParams,
        )
      : [];

    const recentRows = await session.query<{
      call_id: string;
      tool_name: string;
      domain_id: string | null;
      kind: 'chat' | 'agent_routine' | 'system';
      task_id: string;
      outcome: 'ok' | 'error';
      latency_ms: number;
      error: string | null;
      created_at: Date | string;
    }>(
      `${FILTERED}
       select id as call_id, tool_name, domain_id, kind, task_id, outcome, latency_ms, error, created_at
       from filtered
       order by created_at desc
       limit $4`,
      [...filterParams, recentLimit],
    );

    return {
      days: opts.days,
      from: opts.from.toISOString(),
      to: opts.to.toISOString(),
      timezone: opts.timezone,
      scope: opts.subject.kind === 'user' ? 'user' : 'household',
      totals: toTotals(totalsRows[0]),
      byTool: toolRows.map((row) => ({ ...toTotals(row), toolName: row.tool_name, domainId: row.domain_id })),
      byDay: dayRows.map((row) => ({ day: row.day, calls: num(row.calls), errorCalls: num(row.error_calls) })),
      byUser: userRows.map((row) => ({
        userId: row.user_id,
        name: row.name,
        calls: num(row.calls),
        errorCalls: num(row.error_calls),
        avgLatencyMs: Math.round(num(row.avg_latency_ms)),
      })),
      recent: recentRows.map((row) => ({
        callId: row.call_id,
        toolName: row.tool_name,
        domainId: row.domain_id,
        kind: row.kind,
        taskId: row.task_id,
        outcome: row.outcome,
        latencyMs: row.latency_ms,
        error: row.error,
        createdAt: toIso(row.created_at),
      })),
    };
  });
}
