/**
 * @file frontend/src/components/usage/report/TokenMixTable.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the token-mix bar/legend and the shared cost cell
 * @description
 * Draws where a range's tokens went, split into input, cached, cache-write, output and reasoning
 * segments, as one proportional bar plus its legend. It also owns `Cost`, the small cost cell the
 * report's tables reuse, which marks a partial total with an asterisk when the provider reported a
 * charge for only some calls.
 *
 * Both components take a `UsageTotals` prop and render it directly. They perform no IO and hold no
 * state; the token buckets and the percentages are derived per render from the prop.
 *
 * @api-declaration
 *   TokenMix — props: totals (UsageTotals). Renders the segmented mix bar and legend, or a "No token
 *   usage recorded in this range." line when the totals are empty.
 *   Cost — props: totals (UsageTotals). Renders the reported cost, a dash when nothing was reported,
 *   and a trailing marker when the reported calls are fewer than all calls.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageTotals } from '../../../api/types';
import {
  formatCompact,
  formatCount,
  formatPercent,
  formatUsd,
  tokenBuckets,
} from '../usageFormat';

export function TokenMix({ totals }: { totals: UsageTotals }) {
  const buckets = tokenBuckets(totals);
  const total = Object.values(buckets).reduce((sum, value) => sum + value, 0);
  const items = [
    { key: 'input', label: 'Input', value: buckets.input, className: 'usage-seg-input' },
    { key: 'cached', label: 'Cached', value: buckets.cached, className: 'usage-seg-cached' },
    { key: 'cacheWrite', label: 'Cache write', value: buckets.cacheWrite, className: 'usage-seg-cache-write' },
    { key: 'output', label: 'Output', value: buckets.output, className: 'usage-seg-output' },
    { key: 'reasoning', label: 'Reasoning', value: buckets.reasoning, className: 'usage-seg-reasoning' },
  ].filter((item) => item.value > 0);

  if (total <= 0) {
    return <p className="usage-empty">No token usage recorded in this range.</p>;
  }

  return (
    <div className="usage-mix">
      <div className="usage-mix-bar" role="img" aria-label="Token mix">
        {items.map((item) => (
          <div
            key={item.key}
            className={`usage-mix-seg ${item.className}`}
            style={{ flexGrow: item.value }}
            title={`${item.label}: ${formatCount(item.value)} (${formatPercent(item.value, total)})`}
          />
        ))}
      </div>
      <div className="usage-mix-legend">
        {items.map((item) => (
          <span key={item.key} className="usage-legend-item">
            <span className={`usage-legend-swatch ${item.className}`} />
            {item.label} <strong>{formatCompact(item.value)}</strong>
            <span className="usage-muted">{formatPercent(item.value, total)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function Cost({ totals }: { totals: UsageTotals }) {
  if (totals.costReportedCalls === 0) {
    return <span className="usage-muted" title="This provider did not report a charge">—</span>;
  }
  return (
    <span title={`Reported for ${formatCount(totals.costReportedCalls)} of ${formatCount(totals.calls)} calls`}>
      {formatUsd(totals.costUsd)}
      {totals.costReportedCalls < totals.calls ? <span className="usage-partial">*</span> : null}
    </span>
  );
}
