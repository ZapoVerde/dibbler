/**
 * @file frontend/src/components/usage/UsageChart.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the stacked daily usage bar chart
 * @description
 * Draws one column per day of token usage, each bar divided into input, cached, cache-write, output
 * and reasoning segments. In summary mode every day is stacked by token kind; on a per-kind tab
 * `showKinds` is false and the same split is shown for that one kind, with a note under the legend
 * spelling out that a bar is still stacked by kind.
 *
 * It performs no IO and holds no state. The rows arrive as props; the only work it does is derive
 * the day axis from them. `dayKeys` fills in days with no calls — so a quiet week reads as quiet
 * rather than as a gap the eye ignores — and `keyInZone` assigns each instant to a calendar day in
 * the viewer's timezone. Both are pure helpers over the props, so deriving the axis here is still
 * rendering, not a data concern that belongs to a caller.
 *
 * @api-declaration
 *   UsageChart (default) — props: rows, to, days, timezone, showKinds. Renders the stacked daily
 *   chart, or a "No calls in this range yet." line when the derived day list is empty.
 *   UsageChartProps is the local (unexported) shape of those props.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageDayRow } from '../../api/types';
import { formatCompact, tokenBuckets } from './usageFormat';

interface UsageChartProps {
  rows: UsageDayRow[];
  to: string;
  days: number | null;
  timezone: string;
  /** Summary stacks each day by token kind; a per-kind tab shows the same split for one kind. */
  showKinds: boolean;
}

const SEGMENTS = [
  { key: 'input', className: 'usage-seg-input' },
  { key: 'cached', className: 'usage-seg-cached' },
  { key: 'cacheWrite', className: 'usage-seg-cache-write' },
  { key: 'output', className: 'usage-seg-output' },
  { key: 'reasoning', className: 'usage-seg-reasoning' },
] as const;

function keyInZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The dates to render, including days with no calls so a quiet week reads as quiet rather than
 *  as a gap the eye ignores. For all-time, the row range is the only sensible boundary. */
function dayKeys(rows: UsageDayRow[], to: string, days: number | null, timezone: string): string[] {
  if (rows.length === 0) return [];
  const keys = [...new Set(rows.map((row) => row.day))].sort();
  if (days === null) {
    if (keys.length < 2) return keys;
    const out: string[] = [];
    const cursor = new Date(`${keys[0]}T12:00:00Z`);
    const end = new Date(`${keys[keys.length - 1]}T12:00:00Z`);
    while (cursor <= end && out.length < 370) {
      out.push(keyInZone(cursor, timezone));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return out;
  }

  const out: string[] = [];
  const end = new Date(to);
  const start = new Date(end.getTime() - Math.max(0, days - 1) * 24 * 60 * 60 * 1000);
  const cursor = new Date(start);
  while (cursor <= end && out.length < 370) {
    out.push(keyInZone(cursor, timezone));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

export default function UsageChart({ rows, to, days, timezone, showKinds }: UsageChartProps) {
  const daysToShow = dayKeys(rows, to, days, timezone);
  const byDay = new Map<string, UsageDayRow[]>();
  for (const row of rows) {
    const existing = byDay.get(row.day);
    if (existing) existing.push(row);
    else byDay.set(row.day, [row]);
  }

  const columns = daysToShow.map((day) => {
    const dayRows = byDay.get(day) ?? [];
    const buckets = dayRows.reduce(
      (acc, row) => {
        const next = tokenBuckets(row);
        return {
          input: acc.input + next.input,
          cached: acc.cached + next.cached,
          cacheWrite: acc.cacheWrite + next.cacheWrite,
          output: acc.output + next.output,
          reasoning: acc.reasoning + next.reasoning,
        };
      },
      { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 },
    );
    const total = Object.values(buckets).reduce((sum, value) => sum + value, 0);
    return { day, buckets, total };
  });

  const max = Math.max(1, ...columns.map((column) => column.total));
  const labelEvery = columns.length > 45 ? 14 : columns.length > 20 ? 7 : columns.length > 10 ? 3 : 1;

  if (columns.length === 0) {
    return <p className="usage-empty">No calls in this range yet.</p>;
  }

  return (
    <div className="usage-chart">
      <div className="usage-chart-legend">
        {SEGMENTS.map((segment) => (
          <span key={segment.key} className="usage-legend-item">
            <span className={`usage-legend-swatch ${segment.className}`} />
            {segment.key === 'cacheWrite' ? 'cache write' : segment.key}
          </span>
        ))}
        {!showKinds && <span className="usage-chart-note">one bar per day, stacked by token kind</span>}
      </div>
      <div className="usage-chart-plot" role="img" aria-label="Daily token usage">
        {columns.map((column, index) => {
          const height = column.total === 0 ? 0 : Math.max(2, (column.total / max) * 100);
          return (
            <div
              key={column.day}
              className="usage-chart-col"
              title={`${column.day}: ${formatCompact(column.total)} tokens`}
            >
              <div className="usage-chart-track">
                <div className="usage-chart-stack" style={{ height: `${height}%` }}>
                  {SEGMENTS.map((segment) => {
                    const value = column.buckets[segment.key];
                    if (value <= 0) return null;
                    return (
                      <div
                        key={segment.key}
                        className={`usage-chart-seg ${segment.className}`}
                        style={{ flexGrow: value }}
                      />
                    );
                  })}
                </div>
              </div>
              {index % labelEvery === 0 || index === columns.length - 1 ? (
                <span className="usage-chart-label">{column.day.slice(5)}</span>
              ) : (
                <span className="usage-chart-label">&nbsp;</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
