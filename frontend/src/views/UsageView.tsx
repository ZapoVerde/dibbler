/**
 * @file frontend/src/views/UsageView.tsx
 * @stamp 2026-11-26
 * @architectural-role Orchestrator — the Usage tab's shell, scope toggle, range picker, and tab selection
 * @description
 * One top-level tab with a Summary page, an admin-only Limits page, a Tools page and one page per
 * llm_calls.kind. The Summary/Tools/per-kind tabs fetch the same GET /v1/usage family, narrowed by
 * kind; the summary leaves kind unset so it can show the by-kind breakdown. Limits is a different
 * endpoint (GET /v1/usage/limits) because it asks providers rather than reading recorded rows.
 *
 * The in-page tab strip is a single tab stop: arrow keys/Home/End move both selection and focus,
 * following the same ARIA tabs pattern as components/settings/SettingsTabs.tsx.
 *
 * Scope is a second axis: "Me" (the default, available to every member) and "Household" (every
 * member's calls). The Household toggle is rendered only when /v1/whoami said isAdmin, which is
 * "an admin, or nobody is an admin yet" (0097). That is purely so a non-admin member is not offered
 * a control that would fail — the server re-checks on every household request and answers 403
 * otherwise, including for a hand-crafted URL. The Limits tab follows the same rule for the same
 * reason: it reports the workspace's provider balances, one key per deployment.
 *
 * @api-declaration UsageView — default export; props: apiKey, isAdmin.
 * @contract
 *   assertions:
 *     purity:          impure (fetches the usage reports and the provider limits)
 *     state_ownership: [selected section, selected range, selected scope, last report, last limits reading]
 *     external_io:     [GET /v1/usage, GET /v1/usage/tools, GET /v1/usage/limits]
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError, getProviderLimitsReport, getToolUsageReport, getUsageReport } from '../api/client';
import type { ProviderLimitsReport, ToolUsageReport, UsageKind, UsageReport, UsageScope } from '../api/types';
import UsageReportPanel from '../components/usage/UsageReportPanel';
import ToolUsagePanel from '../components/usage/ToolUsagePanel';
import LimitsPanel from '../components/usage/LimitsPanel';
import { kindDescription, kindLabel } from '../components/usage/usageFormat';
import { Page } from '../ui';
import './UsageView.css';

interface UsageViewProps {
  apiKey: string | null;
  /** Whether this member may read the deployment-wide usage report — an admin, or nobody an admin yet
   *  (io/users.ts). Only decides whether the Household toggle is offered. */
  isAdmin: boolean;
}

type UsageSection = 'summary' | 'tools' | 'limits' | UsageKind;

/** The tab strip for this viewer. Limits is offered only to an admin — it shows the workspace's
 *  provider balances, one key per deployment — matching the Household toggle's rule: a control that
 *  would only ever 403 is not offered. The server re-checks regardless. */
function tabsFor(isAdmin: boolean): { id: UsageSection; label: string }[] {
  return [
    { id: 'summary', label: 'Summary' },
    ...(isAdmin ? [{ id: 'limits' as const, label: 'Limits' }] : []),
    { id: 'tools', label: 'Tools' },
    { id: 'chat', label: kindLabel('chat') },
    { id: 'agent_routine', label: kindLabel('agent_routine') },
    { id: 'system', label: kindLabel('system') },
  ];
}

const RANGES: { days: number | null; label: string }[] = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: null, label: 'All time' },
];

const SCOPES: { id: UsageScope; label: string }[] = [
  { id: 'user', label: 'Me' },
  // The id stays `household` — it is the API contract and the persisted scope name. Only the label
  // a person reads changes, because "Household" described the author's deployment rather than what
  // the number is: every member's usage, across the deployment.
  { id: 'household', label: 'Everyone' },
];

export default function UsageView({ apiKey, isAdmin }: UsageViewProps) {
  const [scope, setScope] = useState<UsageScope>('user');
  const [section, setSection] = useState<UsageSection>('summary');
  const [days, setDays] = useState<number | null>(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [toolReport, setToolReport] = useState<ToolUsageReport | null>(null);
  const [limitsReport, setLimitsReport] = useState<ProviderLimitsReport | null>(null);
  const [limitsReadAt, setLimitsReadAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const tabs = tabsFor(isAdmin);

  // A member who is demoted mid-session is still holding the Household toggle they were offered at
  // mount, and possibly the Limits tab. The server would answer 403, which is the real guard;
  // dropping back to 'Me' and off Limits here just keeps the page from sitting on a permanent error
  // for something they no longer have.
  useEffect(() => {
    if (!isAdmin) setScope('user');
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin && section === 'limits') setSection('summary');
  }, [isAdmin, section]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const fail = (err: unknown): void => {
      if (cancelled) return;
      setError(
        err instanceof ApiError && err.status === 403
          ? section === 'limits'
            ? 'Provider limits are limited to admins — they show the deployment\'s balances. Ask an admin to make you one in Settings → Users.'
            : 'Workspace usage is limited to admins. Switch back to Me, or ask an admin to make you one in Settings → Users.'
          : err instanceof Error
            ? err.message
            : 'could not load usage',
      );
    };

    if (section === 'limits') {
      // Limits is deployment-wide whatever the scope toggle says — one key per deployment, not one
      // per member — so the Me/Household control is not offered on this tab and the report is not
      // filtered by it.
      setReport(null);
      setToolReport(null);
      setLimitsReport(null);
      getProviderLimitsReport(apiKey)
        .then((next) => {
          if (cancelled) return;
          setLimitsReport(next);
          setLimitsReadAt(new Date());
        })
        .catch(fail)
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (section === 'tools') {
      setReport(null);
      setLimitsReport(null);
      getToolUsageReport(apiKey, { days, scope })
        .then((next) => {
          if (!cancelled) setToolReport(next);
        })
        .catch(fail)
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      setToolReport(null);
      setLimitsReport(null);
      setReport(null);
      getUsageReport(apiKey, {
        days,
        scope,
        ...(section === 'summary' ? {} : { kind: section }),
      })
        .then((next) => {
          if (!cancelled) setReport(next);
        })
        .catch(fail)
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [apiKey, section, days, scope]);

  // One tab stop, arrow keys/Home/End move selection and focus — the same ARIA tabs pattern as
  // components/settings/SettingsTabs.tsx.
  const tabButtons = useRef(new Map<UsageSection, HTMLButtonElement | null>());

  function moveTab(to: number) {
    const next = tabs[(to + tabs.length) % tabs.length]!;
    setSection(next.id);
    tabButtons.current.get(next.id)?.focus();
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveTab(index + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveTab(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveTab(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveTab(tabs.length - 1);
    }
  }

  const activeKind = section === 'summary' || section === 'tools' || section === 'limits' ? null : section;

  // The Limits tab is deployment-wide by nature and has no day range, so the two controls that shape
  // a report are not offered there rather than being shown and ignored.
  const showsRangeControls = section !== 'limits';

  return (
    <Page width="wide" className="usage-view">
      <header className="usage-head">
        <div>
          <p className="usage-subtitle">
            Token spend from every gated model call, a Limits tab for what each provider has left,
            and a Tools tab for what the handlers actually did. Reported costs are the provider's
            own charge; token counts are always available.
          </p>
        </div>
        <div className="usage-controls">
          {isAdmin && showsRangeControls ? (
            <div className="usage-range" role="group" aria-label="Whose usage">
              {SCOPES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`usage-range-btn${scope === option.id ? ' is-active' : ''}`}
                  onClick={() => setScope(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
          {showsRangeControls ? (
            <div className="usage-range" role="group" aria-label="Date range">
              {RANGES.map((range) => (
                <button
                  key={range.label}
                  type="button"
                  className={`usage-range-btn${days === range.days ? ' is-active' : ''}`}
                  onClick={() => setDays(range.days)}
                >
                  {range.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </header>

      <div className="usage-tabs" role="tablist" aria-label="Usage reports">
        {tabs.map((tab, index) => {
          const selected = section === tab.id;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                tabButtons.current.set(tab.id, element);
              }}
              type="button"
              role="tab"
              id={`usage-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`usage-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={`usage-tab${selected ? ' is-active' : ''}`}
              onClick={() => setSection(tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <section
        role="tabpanel"
        id={`usage-panel-${section}`}
        aria-labelledby={`usage-tab-${section}`}
        className="usage-panel"
      >
        {scope === 'household' && showsRangeControls ? (
          <p className="usage-scope-note">
            Every workspace member's calls. Visible to all members until someone is made an admin in
            Settings → Users — after that it is limited to the admins.
          </p>
        ) : null}
        {section === 'limits' ? (
          <p className="usage-kind-description">
            What each provider says is left on the account, and where this pace lands by the reset.
            The provider's meters are account-wide — a key used anywhere else moves them — so the
            local line on each card is the part Dibbler can vouch for.
          </p>
        ) : null}
        {activeKind ? <p className="usage-kind-description">{kindDescription(activeKind)}</p> : null}
        {loading ? <p className="usage-view-loading">Loading usage…</p> : null}
        {error ? <p className="usage-error">{error}</p> : null}
        {report && !loading ? (
          <UsageReportPanel
            report={report}
            kind={activeKind}
            onSelectKind={(kind) => setSection(kind)}
            showUsers={scope === 'household'}
          />
        ) : null}
        {toolReport && !loading ? <ToolUsagePanel report={toolReport} /> : null}
        {limitsReport && limitsReadAt && !loading ? <LimitsPanel report={limitsReport} now={limitsReadAt} /> : null}
      </section>
    </Page>
  );
}
