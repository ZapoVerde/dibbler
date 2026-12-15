/**
 * @file frontend/src/components/usage/report/KindTable.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the per-kind usage table
 * @description
 * Renders one row per call kind with its call count, token buckets and cost. When the caller passes
 * `onSelectKind` each row becomes a button-like row that opens that kind's own report; without it the
 * table is inert.
 *
 * It performs no IO and holds no state. The rows come straight from `report.byKind` and the click
 * handler is the caller's own prop.
 *
 * @api-declaration
 *   KindTable — props: report (UsageReport), onSelectKind? ((kind) => void). Renders the table, and
 *   marks rows clickable only when a selection handler is supplied.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageKind, UsageReport } from '../../../api/types';
import { formatCompact, formatCount, kindLabel, tokenBuckets } from '../usageFormat';
import { Cost } from './TokenMixTable';

export function KindTable({ report, onSelectKind }: { report: UsageReport; onSelectKind?: (kind: UsageKind) => void }) {
  return (
    <div className="usage-table-wrap">
      <table className="usage-table">
        <thead>
          <tr>
            <th>Kind</th>
            <th className="num">Calls</th>
            <th className="num">Input</th>
            <th className="num">Cached</th>
            <th className="num">Output</th>
            <th className="num">Reasoning</th>
            <th className="num">Total</th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {report.byKind.map((row) => (
            <tr
              key={row.kind}
              className={onSelectKind ? 'usage-clickable' : undefined}
              onClick={onSelectKind ? () => onSelectKind(row.kind) : undefined}
            >
              <td>
                <span className={`usage-kind-dot usage-kind-${row.kind}`} />
                {kindLabel(row.kind)}
              </td>
              <td className="num">{formatCount(row.calls)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).input)}</td>
              <td className="num">{formatCompact(row.cachedInputTokens)}</td>
              <td className="num">{formatCompact(tokenBuckets(row).output)}</td>
              <td className="num">{formatCompact(row.reasoningTokens)}</td>
              <td className="num">{formatCompact(row.totalTokens)}</td>
              <td className="num"><Cost totals={row} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
