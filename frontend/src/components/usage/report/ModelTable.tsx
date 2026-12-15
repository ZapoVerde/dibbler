/**
 * @file frontend/src/components/usage/report/ModelTable.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the per-model usage table
 * @description
 * Renders one row per model and connection with its call count, token buckets, per-call average and
 * cost. Rows recorded before model logging carry an "Unattributed" name and a note saying so rather
 * than being hidden.
 *
 * It performs no IO and holds no state. Everything shown is derived per render from `report.byModel`.
 *
 * @api-declaration
 *   ModelTable — props: report (UsageReport). Renders the table, or a "No calls in this range yet."
 *   line when the model list is empty.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageReport } from '../../../api/types';
import { formatCompact, formatCount, tokenBuckets } from '../usageFormat';
import { Cost } from './TokenMixTable';

export function ModelTable({ report }: { report: UsageReport }) {  if (report.byModel.length === 0) {
    return <p className="usage-empty">No calls in this range yet.</p>;
  }
  return (
    <div className="usage-table-wrap">
      <table className="usage-table">
        <thead>
          <tr>
            <th>Model</th>
            <th className="num">Calls</th>
            <th className="num">Input</th>
            <th className="num">Cached</th>
            <th className="num">Output</th>
            <th className="num">Reasoning</th>
            <th className="num">Total</th>
            <th className="num">Avg / call</th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {report.byModel.map((row) => (
            <tr key={`${row.model ?? 'unattributed'}:${row.connectionName ?? ''}`}>
              <td>
                <div className="usage-model-name">{row.model ?? 'Unattributed'}</div>
                <div className="usage-muted usage-small">
                  {row.model === null ? 'recorded before model logging' : row.connectionName ?? 'connection unknown'}
                </div>
              </td>
              <td className="num">{formatCount(row.calls)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).input)}</td>
              <td className="num">{formatCompact(row.cachedInputTokens)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).output)}</td>
              <td className="num">{formatCompact(row.reasoningTokens)}</td>
              <td className="num">{formatCompact(row.totalTokens)}</td>
              <td className="num">{row.calls > 0 ? formatCompact(row.totalTokens / row.calls) : '—'}</td>
              <td className="num"><Cost totals={row} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
