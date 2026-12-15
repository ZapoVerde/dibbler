/**
 * @file frontend/src/components/usage/report/UserTable.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the per-household-member usage table
 * @description
 * Renders one row per workspace member with its call count, token buckets, share of the range's
 * tokens and cost. It is only meaningful for an admin's household report; a personal report would be
 * a single row repeating the totals above it, so the caller decides whether to render it at all.
 *
 * It performs no IO and holds no state. The share is derived per render from `report.byUser`.
 *
 * @api-declaration
 *   UserTable — props: report (UsageReport). Renders the table, or a "No calls in this range yet."
 *   line when the member list is empty.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageReport } from '../../../api/types';
import { formatCompact, formatCount, formatPercent, tokenBuckets } from '../usageFormat';
import { Cost } from './TokenMixTable';

export function UserTable({ report }: { report: UsageReport }) {
  if (report.byUser.length === 0) {
    return <p className="usage-empty">No calls in this range yet.</p>;
  }
  const grandTotal = report.byUser.reduce((sum, row) => sum + row.totalTokens, 0);
  return (
    <div className="usage-table-wrap">
      <table className="usage-table">
        <thead>
          <tr>
            <th>Member</th>
            <th className="num">Calls</th>
            <th className="num">Input</th>
            <th className="num">Cached</th>
            <th className="num">Output</th>
            <th className="num">Reasoning</th>
            <th className="num">Total</th>
            <th className="num">Share</th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {report.byUser.map((row) => (
            <tr key={row.userId}>
              <td>
                <div className="usage-model-name">{row.name ?? 'Unnamed member'}</div>
                <div className="usage-muted usage-small">{row.userId}</div>
              </td>
              <td className="num">{formatCount(row.calls)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).input)}</td>
              <td className="num">{formatCompact(row.cachedInputTokens)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).output)}</td>
              <td className="num">{formatCompact(row.reasoningTokens)}</td>
              <td className="num">{formatCompact(row.totalTokens)}</td>
              <td className="num">{formatPercent(row.totalTokens, grandTotal)}</td>
              <td className="num"><Cost totals={row} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
