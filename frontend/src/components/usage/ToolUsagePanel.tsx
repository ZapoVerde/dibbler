/**
 * @file frontend/src/components/usage/ToolUsagePanel.tsx
 * @stamp 2026-11-08
 * @architectural-role Pure Presentation — the Usage page's Tools tab
 * @description
 * Renders GET /v1/usage/tools: calls, errors, average and p95 latency by tool, a per-day count, a
 * per-member table on the deployment view, and the most recent invocations. Deliberately no token
 * or cost columns — a tool call has neither; it has a duration and an outcome.
 *
 * @api-declaration ToolUsagePanel — props: report.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { ToolUsageReport } from '../../api/types';
import { formatCount, formatDateTime } from './usageFormat';

function latency(value: number): string {
  return value > 0 ? `${formatCount(value)} ms` : '—';
}

export default function ToolUsagePanel({ report }: { report: ToolUsageReport }) {
  return (
    <div className="usage-report">
      <div className="usage-kpis">
        <div className="usage-kpi">
          <span className="usage-kpi-label">Calls</span>
          <strong>{formatCount(report.totals.calls)}</strong>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">Failed</span>
          <strong>{formatCount(report.totals.errorCalls)}</strong>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">Avg latency</span>
          <strong>{latency(report.totals.avgLatencyMs)}</strong>
        </div>
        <div className="usage-kpi">
          <span className="usage-kpi-label">p95 latency</span>
          <strong>{latency(report.totals.p95LatencyMs)}</strong>
        </div>
      </div>

      <section className="usage-card">
        <div className="usage-card-head"><h3>By tool</h3></div>
        {report.byTool.length === 0 ? (
          <p className="usage-empty">No tool calls recorded in this range.</p>
        ) : (
          <div className="usage-table-wrap">
            <table className="usage-table usage-table-dense">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Domain</th>
                  <th className="num">Calls</th>
                  <th className="num">Failed</th>
                  <th className="num">Avg</th>
                  <th className="num">p95</th>
                </tr>
              </thead>
              <tbody>
                {report.byTool.map((row) => (
                  <tr key={`${row.toolName}:${row.domainId ?? ''}`}>
                    <td><span className="usage-model-name">{row.toolName}</span></td>
                    <td><span className="usage-muted">{row.domainId ?? '—'}</span></td>
                    <td className="num">{formatCount(row.calls)}</td>
                    <td className="num">
                      {row.errorCalls > 0
                        ? <span className="usage-outcome usage-outcome-error">{formatCount(row.errorCalls)}</span>
                        : '0'}
                    </td>
                    <td className="num">{latency(row.avgLatencyMs)}</td>
                    <td className="num">{latency(row.p95LatencyMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {report.byUser.length > 0 ? (
        <section className="usage-card">
          <div className="usage-card-head"><h3>By member</h3></div>
          <div className="usage-table-wrap">
            <table className="usage-table usage-table-dense">
              <thead>
                <tr>
                  <th>Member</th>
                  <th className="num">Calls</th>
                  <th className="num">Failed</th>
                  <th className="num">Avg</th>
                </tr>
              </thead>
              <tbody>
                {report.byUser.map((row) => (
                  <tr key={row.userId}>
                    <td>{row.name ?? row.userId}</td>
                    <td className="num">{formatCount(row.calls)}</td>
                    <td className="num">{formatCount(row.errorCalls)}</td>
                    <td className="num">{latency(row.avgLatencyMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="usage-card">
        <div className="usage-card-head"><h3>Recent calls</h3></div>
        {report.recent.length === 0 ? (
          <p className="usage-empty">No tool calls recorded in this range.</p>
        ) : (
          <div className="usage-table-wrap">
            <table className="usage-table usage-table-dense">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Tool</th>
                  <th>Kind</th>
                  <th>Outcome</th>
                  <th className="num">Latency</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {report.recent.map((row) => (
                  <tr key={row.callId}>
                    <td className="usage-nowrap">{formatDateTime(row.createdAt)}</td>
                    <td><span className="usage-model-name">{row.toolName}</span></td>
                    <td><span className="usage-muted">{row.kind}</span></td>
                    <td>
                      <span className={`usage-outcome usage-outcome-${row.outcome}`}>{row.outcome}</span>
                    </td>
                    <td className="num">{latency(row.latencyMs)}</td>
                    <td><span className="usage-small usage-muted">{row.error ?? '—'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
