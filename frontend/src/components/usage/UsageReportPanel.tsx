/**
 * @file frontend/src/components/usage/UsageReportPanel.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — lays out one usage report as KPIs, a chart and its tables
 * @description
 * The usage screen's body: a row of headline figures (calls, tokens, cost), the daily chart, and
 * then whichever tables the current tab needs — token mix, per-kind, per-model, per-member, and the
 * recent-calls list. It takes an already-built `UsageReport` and decides only how to arrange it; it
 * fetches nothing and keeps no state, so switching tabs or ranges is the caller's decision and this
 * file simply renders the report it is handed.
 *
 * The tables themselves live in `./report/` — one module per table, each Pure Presentation. They
 * were pulled out of this file when it crossed the §10 budget; the split followed the existing
 * component boundaries rather than inventing new ones, so the panel is now the layout and the
 * tables are the pieces. `kind` being null means the summary tab (all kinds together); a per-kind
 * tab passes that kind so the tables can narrow themselves.
 *
 * @api-declaration
 *   UsageReportPanelProps — report: UsageReport, kind: UsageKind | null (null on the summary tab),
 *     onSelectKind?: (kind) => void, showUsers?: boolean (only an admin's household report has a
 *     meaningful per-member breakdown).
 *   UsageReportPanel (default) — renders the KPI row, UsageChart, and the token-mix/kind/model/
 *     member/recent tables for the given report and tab.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageKind, UsageReport } from '../../api/types';
import UsageChart from './UsageChart';
import { KindTable } from './report/KindTable';
import { ModelTable } from './report/ModelTable';
import { RecentTable } from './report/RecentTable';
import { TokenMix } from './report/TokenMixTable';
import { UserTable } from './report/UserTable';
import {
  formatCompact,
  formatCount,
  formatPercent,
  formatUsd,
  tokenBuckets,
} from './usageFormat';

interface UsageReportPanelProps {
  report: UsageReport;
  /** null on the summary tab; one kind on a per-kind tab. */
  kind: UsageKind | null;
  onSelectKind?: (kind: UsageKind) => void;
  /** True only for an admin's household report, where a per-member breakdown is meaningful. */
  showUsers?: boolean;
}

export default function UsageReportPanel({ report, kind, onSelectKind, showUsers = false }: UsageReportPanelProps) {
  const totals = report.totals;
  const buckets = tokenBuckets(totals);
  const inputTotal = buckets.input + buckets.cached + buckets.cacheWrite;

  return (
    <div className="usage-report">
      <div className="usage-kpis">
        <div className="usage-kpi">
          <span className="usage-kpi-label">Calls</span>
          <strong>{formatCount(totals.calls)}</strong>
          <span className="usage-muted">
            {formatCount(totals.okCalls)} ok{totals.failedCalls > 0 ? ` · ${formatCount(totals.failedCalls)} failed/refused` : ''}
          </span>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">Tokens</span>
          <strong>{formatCompact(totals.totalTokens)}</strong>
          <span className="usage-muted">{formatCompact(buckets.input)} in · {formatCompact(buckets.output)} out</span>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">Reported cost</span>
          <strong>{totals.costReportedCalls === 0 ? '—' : formatUsd(totals.costUsd)}</strong>
          <span className="usage-muted">
            {totals.costReportedCalls === 0
              ? 'provider did not report'
              : `${formatPercent(totals.costReportedCalls, totals.calls)} of calls`}
          </span>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">Cache hit</span>
          <strong>{formatPercent(buckets.cached, inputTotal)}</strong>
          <span className="usage-muted">{formatCompact(buckets.cached)} cached input</span>
        </div>
      </div>

      <section className="usage-card">
        <div className="usage-card-head">
          <div>
            <h2>Token mix</h2>
            <p className="usage-hint">Where this range's tokens went, with cache and reasoning split out where the provider reported them.</p>
          </div>
        </div>
        <TokenMix totals={totals} />
      </section>

      <section className="usage-card">
        <div className="usage-card-head">
          <div>
            <h2>Daily tokens</h2>
            <p className="usage-hint">One bar per day; gaps are days with no calls.</p>
          </div>
        </div>
        <UsageChart
          rows={report.byDay}
          to={report.to}
          days={report.days}
          timezone={report.timezone}
          showKinds={kind === null}
        />
      </section>

      {kind === null ? (
        <section className="usage-card">
          <div className="usage-card-head">
            <div>
              <h2>By call kind</h2>
              <p className="usage-hint">Select a kind to open its full report.</p>
            </div>
          </div>
          <KindTable report={report} onSelectKind={onSelectKind} />
        </section>
      ) : null}

      {showUsers ? (
        <section className="usage-card">
          <div className="usage-card-head">
            <div>
              <h2>By member</h2>
              <p className="usage-hint">Who the workspace's spend belongs to. Share is of total tokens in this range.</p>
            </div>
          </div>
          <UserTable report={report} />
        </section>
      ) : null}

      <section className="usage-card">
        <div className="usage-card-head">
          <div>
            <h2>By model</h2>
            <p className="usage-hint">Per-call averages are the useful column when comparing a switch — totals also move with how often you chatted.</p>
          </div>
        </div>
        <ModelTable report={report} />
      </section>

      <section className="usage-card">
        <div className="usage-card-head">
          <div>
            <h2>Recent calls</h2>
            <p className="usage-hint">The last {formatCount(report.recent.length)} gated calls{report.scope === 'household' ? ' across every member' : ''}. Failed and refused calls carry no token counts.</p>
          </div>
        </div>
        <RecentTable report={report} kind={kind} />
      </section>
    </div>
  );
}
