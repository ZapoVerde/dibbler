/**
 * @file orchestrator/src/io/usage/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — row-to-report mappers for the usage aggregate
 * @description
 * The translation layer between the SQL rows report.ts reads and the wire shapes the Usage tab
 * consumes, moved verbatim out of io/usage.ts when that file outgrew the §10 budget. Nothing here
 * queries: each function takes a row (or a kind) and returns the corresponding report value.
 *
 * `num` is the one coercion every string-typed Postgres aggregate goes through: bigint counts and
 * numeric sums arrive as text, and a missing value must read as zero rather than NaN. `toTotals`
 * is the single place the snake_case token buckets become camelCase, so every dimension of the
 * report — totals, per-kind, per-model, per-user, per-day — rounds and coerces identically.
 * `emptyKind` supplies the zero row that keeps a kind with no calls visible in byKind, and
 * `toCall` maps a recent-call row, preserving null cost as null ("not reported", never zero) while
 * the always-present token columns default to zero.
 *
 * @api-declaration
 * num(value) -> number — finite number or 0
 * toTotals(row) -> UsageTotals — the shared snake_case-to-camelCase bucket mapping
 * emptyKind(kind) -> UsageKindRow — an all-zero row for a kind with no calls
 * toCall(row) -> UsageCallRow — one recent call, ISO timestamp, null cost preserved
 *
 * @contract
 *   assertions:
 *     purity:          pure (row in, derived value out; no IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  RawCallRow,
  RawTotals,
  UsageCallRow,
  UsageKind,
  UsageKindRow,
  UsageTotals,
} from './types.js';

function num(value: string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function toTotals(row: RawTotals): UsageTotals {
  return {
    calls: num(row.calls),
    okCalls: num(row.ok_calls),
    failedCalls: num(row.failed_calls),
    promptTokens: num(row.prompt_tokens),
    cachedInputTokens: num(row.cached_input_tokens),
    cacheWriteTokens: num(row.cache_write_tokens),
    completionTokens: num(row.completion_tokens),
    reasoningTokens: num(row.reasoning_tokens),
    totalTokens: num(row.total_tokens),
    costUsd: num(row.cost_usd),
    costReportedCalls: num(row.cost_reported_calls),
  };
}

export function emptyKind(kind: UsageKind): UsageKindRow {
  return {
    kind,
    calls: 0,
    okCalls: 0,
    failedCalls: 0,
    promptTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costReportedCalls: 0,
  };
}

export function toCall(row: RawCallRow): UsageCallRow {
  return {
    callId: row.call_id,
    kind: row.kind,
    taskId: row.task_id,
    taskLabel: row.task_label,
    outcome: row.outcome,
    model: row.model,
    connectionName: row.connection_name,
    promptTokens: row.prompt_tokens ?? 0,
    cachedInputTokens: row.cached_input_tokens ?? 0,
    cacheWriteTokens: row.cache_write_tokens ?? 0,
    completionTokens: row.completion_tokens ?? 0,
    reasoningTokens: row.reasoning_tokens ?? 0,
    totalTokens: row.total_tokens ?? 0,
    costUsd: row.cost_usd === null ? null : num(row.cost_usd),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
