/**
 * @file frontend/src/components/usage/report/RecentTable.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the most-recent individual calls table
 * @description
 * Renders one row per recent gated call: when, kind (unless the caller is already on a per-kind tab),
 * model, task with its outcome marker, token buckets and cost. Failed and refused calls carry no
 * token counts, so their token cells read as zero rather than being special-cased away.
 *
 * It performs no IO and holds no state. `kind` is only used to decide whether the Kind column is
 * worth repeating; all other data comes from `report.recent`.
 *
 * @api-declaration
 *   RecentTable — props: report (UsageReport), kind (UsageKind | null). Renders the dense table, or a
 *   "No calls in this range yet." line when no calls were recorded.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageKind, UsageReport } from '../../../api/types';
import { formatCompact, formatDateTime, formatUsd, kindLabel } from '../usageFormat';

export function RecentTable({ report, kind }: { report: UsageReport; kind: UsageKind | null }) {
  if (report.recent.length === 0) {
    return <p className="usage-empty">No calls in this range yet.</p>;
  }
  return (
    <div className="usage-table-wrap">
      <table className="usage-table usage-table-dense">
        <thead>
          <tr>
            <th>When</th>
            {kind ? null : <th>Kind</th>}
            <th>Model</th>
            <th>Task</th>
            <th className="num">Input</th>
            <th className="num">Cached</th>
            <th className="num">Output</th>
            <th className="num">Reasoning</th>
            <th className="num">Total</th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {report.recent.map((row) => (
            <tr key={row.callId}>
              <td className="usage-nowrap">{formatDateTime(row.createdAt, report.timezone)}</td>
              {kind ? null : (
                <td>
                  <span className={`usage-kind-dot usage-kind-${row.kind}`} />
                  {kindLabel(row.kind)}
                </td>
              )}
              <td className="usage-model-name">{row.model ?? '—'}</td>
              <td className="usage-task" title={row.taskId}>
                {row.taskLabel ?? row.taskId}
                {row.outcome !== 'ok' ? <span className={`usage-outcome usage-outcome-${row.outcome}`}>{row.outcome}</span> : null}
              </td>
              <td className="num">{formatCompact(Math.max(0, row.promptTokens - row.cachedInputTokens - row.cacheWriteTokens))}</td>
              <td className="num">{formatCompact(row.cachedInputTokens)}</td>
              <td className="num">{formatCompact(Math.max(0, row.completionTokens - row.reasoningTokens))}</td>
              <td className="num">{formatCompact(row.reasoningTokens)}</td>
              <td className="num">{formatCompact(row.totalTokens)}</td>
              <td className="num">{row.costUsd === null ? <span className="usage-muted">—</span> : formatUsd(row.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
