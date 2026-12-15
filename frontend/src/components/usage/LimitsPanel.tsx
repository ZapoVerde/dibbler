/**
 * @file frontend/src/components/usage/LimitsPanel.tsx
 * @stamp 2026-11-26
 * @architectural-role Pure Presentation — the Usage page's Limits tab
 * @description
 * One card per AI provider: the verdict first, then the figures it came from, then this deployment's
 * own share. The verdict leads because that is the question ("am I going to run out?"); the numbers
 * follow so it can be checked rather than trusted.
 *
 * A card is drawn for every provider the deployment knows about, including the ones with nothing to
 * read. That is the point: a page that showed only the providers that answered would be read as
 * "the others are fine". `missing` and `unsupported` say which of the two it is and what would
 * change it.
 *
 * The provider figures are account-wide and this deployment's share is not, so the two are drawn in
 * separate rows with a sentence between them, never summed or subtracted into one number. The page
 * cannot see usage from keys used elsewhere, and pretending otherwise is how a usage page becomes
 * quietly wrong.
 *
 * @api-declaration
 * LimitsPanel — props: report (ProviderLimitsReport), now (Date, so relative reset times are stable
 *   across a render)
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ProviderLimit, ProviderLimitsReport } from '../../api/types';
import {
  barWidth,
  formatBalance,
  formatPercent,
  formatReset,
  formatUsd,
  levelLabel,
  levelTone,
  projectionMarker,
  projectionSentence,
  runwaySentence,
  stateLabel,
  unknownReason,
} from './limitsFormat';

interface LimitsPanelProps {
  report: ProviderLimitsReport;
  /** The moment the report is being read at, so "in 3h" does not drift between cards. */
  now: Date;
}

export default function LimitsPanel({ report, now }: LimitsPanelProps) {
  const generated = new Date(report.generatedAt);

  return (
    <div className="usage-report">
      <p className="usage-hint limits-generated">
        Read from each provider {Number.isNaN(generated.getTime()) ? 'just now' : `at ${generated.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`}
        {`, reused for ${report.cacheSeconds}s.`} A provider's own meter is account-wide; the local
        figures are what Dibbler itself spent.
      </p>
      <div className="limits-grid">
        {report.providers.map((provider) => (
          <ProviderCard key={provider.id} provider={provider} now={now} />
        ))}
      </div>
    </div>
  );
}

function ProviderCard({ provider, now }: { provider: ProviderLimit; now: Date }) {
  const tone = levelTone(provider.assessment.level);
  // When the provider was never read (no key, no usage API, a failed call) the badge says *that*
  // rather than a verdict — "Cannot tell" beside "Not connected" is two ways of saying one thing,
  // and the state is the more useful of them.
  const badge = provider.state === 'ok' ? levelLabel(provider.assessment.level) : stateLabel(provider.state);

  return (
    <section className={`limits-card limits-${tone}`} aria-label={provider.label}>
      <header className="limits-card-head">
        <div className="limits-card-title">
          <h2>{provider.label}</h2>
          {/* The plan tier, when the provider states one. The state is carried by the badge, so it is
              not repeated here. */}
          {provider.plan !== null ? <span className="limits-plan">{provider.plan}</span> : null}
        </div>
        <span className={`limits-verdict limits-verdict-${tone}`}>{badge}</span>
      </header>

      {provider.reason !== null ? <p className="limits-reason">{provider.reason}</p> : null}
      {unknownReason(provider) !== null ? <p className="limits-reason">{unknownReason(provider)}</p> : null}

      {provider.windows.length > 0 ? (
        <div className="limits-windows">
          {provider.windows.map((window) => (
            <div key={window.id} className="limits-window">
              <div className="limits-window-head">
                <span className="limits-window-label">{window.label}</span>
                <span className="limits-window-percent">{formatPercent(window.usedPercent)}</span>
              </div>
              <div className="limits-bar" role="img" aria-label={`${window.label} ${formatPercent(window.usedPercent)} used`}>
                <div className="limits-bar-fill" style={{ width: barWidth(window.usedPercent) }} />
                {projectionMarker(window) ? (
                  <span className="limits-bar-projection" style={{ left: projectionMarker(window) ?? '0%' }} />
                ) : null}
              </div>
              <div className="limits-window-foot">
                <span className="usage-muted">resets {formatReset(window.resetsAt, now)}</span>
                {window.limited ? <span className="limits-limited">rate-limited now</span> : null}
              </div>
              {projectionSentence(window) ? (
                <p className="limits-projection">{projectionSentence(window)}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {provider.balance !== null ? (
        <div className="limits-row">
          <span className="limits-row-label">Balance</span>
          <strong>{formatBalance(provider.balance.currency, provider.balance.total)}</strong>
          {provider.balance.granted !== null && provider.balance.granted > 0 ? (
            <span className="usage-muted">
              ({formatBalance(provider.balance.currency, provider.balance.granted)} granted)
            </span>
          ) : null}
        </div>
      ) : null}

      {provider.cap !== null ? (
        <div className="limits-row">
          <span className="limits-row-label">Key cap</span>
          <strong>{formatUsd(provider.cap.remainingUsd)} left</strong>
          <span className="usage-muted">
            of {formatUsd(provider.cap.limitUsd)}
            {provider.cap.resetInterval !== null ? ` · resets ${provider.cap.resetInterval}` : ''}
          </span>
        </div>
      ) : null}

      {provider.spend !== null ? (
        <div className="limits-row">
          <span className="limits-row-label">Spent</span>
          <span>
            {formatUsd(provider.spend.dailyUsd ?? 0)} today · {formatUsd(provider.spend.weeklyUsd ?? 0)} this week ·{' '}
            {formatUsd(provider.spend.monthlyUsd ?? 0)} this month
          </span>
        </div>
      ) : null}

      {runwaySentence(provider.assessment) ? (
        <p className="limits-runway">{runwaySentence(provider.assessment)}</p>
      ) : null}

      <div className="limits-local">
        {provider.local === null || provider.local.calls === 0 ? (
          <span className="usage-muted">No calls from Dibbler in the last 30 days.</span>
        ) : (
          <>
            <span className="usage-muted">From Dibbler, last {provider.local.lookbackDays} days:</span>{' '}
            <strong>{provider.local.calls.toLocaleString()}</strong> calls ·{' '}
            <strong>{formatUsd(provider.local.costUsd)}</strong> reported
            {provider.local.costUsd === 0 ? (
              <span className="usage-muted"> — the provider reports no per-call cost, so this page cannot price them</span>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
