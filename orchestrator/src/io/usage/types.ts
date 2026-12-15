/**
 * @file orchestrator/src/io/usage/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the usage report's public vocabulary and raw row shapes
 * @description
 * Every type the Usage tab, the get_usage tool and the report builders name, moved verbatim out of
 * io/usage.ts when that file outgrew the §10 budget. The façade at io/usage.ts re-exports the
 * public half, so importers never learned where the declarations moved.
 *
 * The scope union is the important declaration here, and its rationale stays with it: a report
 * covers exactly one member or the whole household, and that is a tagged union rather than a
 * nullable userId so the deployment branch is visible at the call site instead of implied by a
 * null. USAGE_KINDS is the closed kind list the byKind breakdown is built from, which is what lets
 * a kind with no calls still appear as a zero row.
 *
 * The Raw* interfaces describe what the aggregate SQL returns: Postgres hands back bigint counts
 * and numeric sums as strings, and nullable columns as null, so these are deliberately looser than
 * the wire types. They are exported for model.ts and report.ts to share; the façade does not
 * re-export them because they were never part of the public surface.
 *
 * @api-declaration
 * USAGE_KINDS, UsageKind, UsageTotals, UsageKindRow, UsageModelRow, UsageUserRow, UsageDayRow,
 * UsageCallRow, UsageReport, UsageScope, UsageSubject, UsageReportOptions — the same names and
 * signatures the pre-split io/usage.ts exported.
 * RawTotals, RawKindRow, RawModelRow, RawUserRow, RawDayRow, RawCallRow — the SQL row shapes,
 * module-internal rather than public.
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations and one constant; nothing performs IO)
 *     state_ownership: []
 *     external_io:     []
 */

export const USAGE_KINDS = ['chat', 'agent_routine', 'system'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export interface UsageTotals {
  calls: number;
  okCalls: number;
  failedCalls: number;
  promptTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  /** Sum of provider-reported charges. Zero when none were reported; costReportedCalls says how
   *  much of the call count that sum actually covers. */
  costUsd: number;
  costReportedCalls: number;
}

export interface UsageKindRow extends UsageTotals {
  kind: UsageKind;
}

export interface UsageModelRow extends UsageTotals {
  model: string | null;
  connectionName: string | null;
}

/** One workspace member's share of a deployment-scoped report. Only present when the caller asked
 *  for scope=household; a personal report is by definition one row and does not repeat it. */
export interface UsageUserRow extends UsageTotals {
  userId: string;
  /** users.name, or null for a user_id with no row (should not happen — llm_calls.user_id is a
   *  FK — but a missing name must never drop the spend from the report). */
  name: string | null;
}

export interface UsageDayRow extends UsageTotals {
  day: string;
  kind: UsageKind;
}

export interface UsageCallRow {
  callId: string;
  kind: UsageKind;
  taskId: string;
  taskLabel: string | null;
  outcome: 'ok' | 'refused' | 'error';
  model: string | null;
  connectionName: string | null;
  promptTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number | null;
  createdAt: string;
}

export interface UsageReport {
  /** null means all time. */
  days: number | null;
  from: string;
  to: string;
  timezone: string;
  kind: UsageKind | null;
  /** 'user' for a personal report, 'household' for the admin view. Echoed so the page can label
   *  itself from the response rather than from its own remembered toggle state. */
  scope: UsageScope;
  totals: UsageTotals;
  byKind: UsageKindRow[];
  byModel: UsageModelRow[];
  /** Empty for a personal report. */
  byUser: UsageUserRow[];
  byDay: UsageDayRow[];
  recent: UsageCallRow[];
}

export type UsageScope = 'user' | 'household';

/** Who a report covers. See this file's header for why this is a union rather than a nullable
 *  userId — the deployment branch must be visible at the call site, not inferred from a null. */
export type UsageSubject = { kind: 'user'; userId: string } | { kind: 'household' };

export interface UsageReportOptions {
  subject: UsageSubject;
  /** null = all time. */
  days: number | null;
  from: Date;
  to: Date;
  timezone: string;
  kind?: UsageKind;
  recentLimit?: number;
}

export interface RawTotals {
  calls: string;
  ok_calls: string;
  failed_calls: string;
  prompt_tokens: string;
  cached_input_tokens: string;
  cache_write_tokens: string;
  completion_tokens: string;
  reasoning_tokens: string;
  total_tokens: string;
  cost_usd: string;
  cost_reported_calls: string;
}

export interface RawModelRow extends RawTotals {
  model: string | null;
  connection_name: string | null;
}

export interface RawUserRow extends RawTotals {
  user_id: string;
  name: string | null;
}

export interface RawKindRow extends RawTotals {
  kind: UsageKind;
}

export interface RawDayRow extends RawTotals {
  day: string;
  kind: UsageKind;
}

export interface RawCallRow {
  call_id: string;
  kind: UsageKind;
  task_id: string;
  task_label: string | null;
  outcome: 'ok' | 'refused' | 'error';
  model: string | null;
  connection_name: string | null;
  prompt_tokens: number | null;
  cached_input_tokens: number | null;
  cache_write_tokens: number | null;
  completion_tokens: number | null;
  reasoning_tokens: number | null;
  total_tokens: number | null;
  cost_usd: string | null;
  created_at: Date | string;
}
