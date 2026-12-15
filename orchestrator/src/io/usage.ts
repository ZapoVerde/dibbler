/**
 * @file orchestrator/src/io/usage.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the usage modules
 * @description
 * The public import boundary for the usage report behind GET /v1/usage and the get_usage tool.
 * server/usageServer.ts and tools/getUsageTool.ts import these names from this path, so this file
 * stays a façade rather than forcing them to care where the implementation moved. It contains no
 * implementation and must not accumulate any again.
 *
 * The reader was one 382-line IO Wrapper, over the §10 budget. It is now split along the seams
 * its own preamble already implied, one role per module under usage/:
 *
 *   types.ts   Pure Function — USAGE_KINDS, UsageKind, UsageTotals, UsageKindRow, UsageModelRow,
 *              UsageUserRow, UsageDayRow, UsageCallRow, UsageReport, UsageScope, UsageSubject,
 *              UsageReportOptions, plus the Raw* SQL row shapes shared with the other modules
 *   model.ts   Pure Function — num, toTotals, emptyKind, toCall: the row-to-report mappers, so
 *              every dimension coerces and rounds identically
 *   report.ts  IO Wrapper — buildUsageReport (the aggregate SQL inside a caller-owned
 *              transaction) and getUsageReport (the same, opening the transaction)
 *
 * Behaviour is unchanged: the same WHERE shape and parameter positions, the same per-kind zero
 * rows, the same household-only per-user branch, the same recent-call clamp and ordering, and the
 * same null-means-not-reported handling for cost.
 *
 * @api-declaration
 * USAGE_KINDS, UsageKind, UsageTotals, UsageKindRow, UsageModelRow, UsageUserRow, UsageDayRow,
 * UsageCallRow, UsageReport, UsageScope, UsageSubject, UsageReportOptions — the wire shape the
 * frontend consumes.
 * getUsageReport(db, opts) — aggregate llm_calls over [from, to), optionally one kind, for one
 *   user or the whole household.
 * buildUsageReport(session, opts) — the same aggregation inside a caller-owned transaction.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export {
  USAGE_KINDS,
  type UsageCallRow,
  type UsageDayRow,
  type UsageKind,
  type UsageKindRow,
  type UsageModelRow,
  type UsageReport,
  type UsageReportOptions,
  type UsageScope,
  type UsageSubject,
  type UsageTotals,
  type UsageUserRow,
} from './usage/types.js';
export { buildUsageReport, getUsageReport } from './usage/report.js';
