/**
 * @file frontend/src/views/EntityView.tsx
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — one entity page, parameterised by the entity's kind
 * @description
 * Fetches GET /v1/entities/:id and renders the same header/timeline for a person and an
 * organisation, with one kind-specific block: organisations get spend by month when there is
 * spend to show, and a person gets last contact. Recent mail is shown for both, because a
 * role-account organisation (a bank, a school, the tax office) is exactly the kind of entity whose
 * mail history is worth reading — and before 2026-11-16 it was hidden behind the person branch.
 * The chart spec is hard-coded from the returned monthly totals
 * and passed through the existing sanitizeChartSpec before ChartBlock sees it; no model authors any
 * part of this page.
 *
 * Every section has an explicit empty state ("No aliases", "No events yet", "No emails yet"), and a
 * block with nothing to draw is omitted rather than rendered empty — an organisation page used to
 * show a blank "No spend recorded yet" card above its real content.
 *
 * @api-declaration
 * EntityView — props: apiKey, entityId, onBack.
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetches /v1/entities/:id and household timezone)
 *     state_ownership: [loaded entity detail]
 *     external_io:     [Dibbler HTTP API]
 */

import { useEffect, useMemo, useState } from 'react';
import { ApiError, getEntity, getTimezone } from '../api/client';
import type { EntityDetail, SpendMonth, TimelineEvent } from '../api/types';
import ChartBlock from '../components/charts/ChartBlock';
import { sanitizeChartSpec } from '../components/charts/sanitizeChartSpec';
import EventList from '../components/events/EventList';
import { Badge, Button, Chip, EmptyState, GroupHeading, Page } from '../ui';
import './EntityView.css';

interface EntityViewProps {
  apiKey: string | null;
  entityId: string;
  onBack: () => void;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function formatDateTime(instant: string | null, timeZone: string): string {
  if (!instant) return 'Never';
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return 'Never';
  return date.toLocaleString(undefined, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatMonth(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return month;
  return date.toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short' });
}

function spendSpec(rows: SpendMonth[]): Record<string, unknown> | null {
  if (rows.length === 0) return null;
  const values = [...rows]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((row) => ({ month: formatMonth(row.month), spend: row.total }));
  const currency = rows[0]?.currency ?? 'AUD';
  return {
    data: { values },
    mark: { type: 'bar', tooltip: true },
    encoding: {
      x: { field: 'month', type: 'ordinal', title: 'Month' },
      y: { field: 'spend', type: 'quantitative', title: `Spend (${currency})` },
    },
  };
}

export default function EntityView({ apiKey, entityId, onBack }: EntityViewProps) {
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [timezone, setTimezone] = useState('UTC');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);
    Promise.all([
      getEntity(apiKey, entityId),
      getTimezone(apiKey).catch(() => 'UTC'),
    ])
      .then(([nextDetail, tz]) => {
        if (cancelled) return;
        setDetail(nextDetail);
        setTimezone(tz);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, 'could not load this entity'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiKey, entityId]);

  const entityNames = useMemo(
    () => (detail ? new Map([[detail.entity.entityId, detail.entity.canonicalName]]) : new Map<string, string>()),
    [detail],
  );

  const emailEvents = useMemo(
    () => (detail ? detail.events.filter((event) => event.kind === 'email.received') : []),
    [detail],
  );

  const spec = useMemo(() => (detail ? spendSpec(detail.spendByMonth) : null), [detail]);
  const sanitized = useMemo(() => (spec ? sanitizeChartSpec(spec) : null), [spec]);

  if (loading) {
    return (
      <Page width="wide" className="entity-view">
        <p className="entity-loading">Loading entity…</p>
      </Page>
    );
  }

  if (error || !detail) {
    return (
      <Page width="wide" className="entity-view">
        <Button variant="quiet" onClick={onBack}>
          ← Back to timeline
        </Button>
        <div className="entity-error">{error ?? 'entity not found'}</div>
      </Page>
    );
  }

  const { entity, aliases, eventCounts, events, spendByMonth } = detail;
  const lastContact = emailEvents[0] ?? null;

  return (
    <Page width="wide" className="entity-view">
      <div className="entity-topbar">
        <Button variant="quiet" onClick={onBack}>
          ← Back to timeline
        </Button>
      </div>

      <header className="entity-header">
        <div className="entity-title-row">
          <h2 className="view-heading">{entity.canonicalName}</h2>
          <Badge tone={entity.kind === 'organisation' ? 'success' : 'secondary'} pill>
            {entity.kind === 'organisation' ? 'Organisation' : 'Person'}
          </Badge>
        </div>
        <div className="entity-metrics">
          <div className="entity-metric">
            <span className="entity-metric-label">Events</span>
            <strong>{entity.eventCount}</strong>
          </div>
          <div className="entity-metric">
            <span className="entity-metric-label">Last event</span>
            <strong>{formatDateTime(entity.lastEventAt, timezone)}</strong>
          </div>
          <div className="entity-metric">
            <span className="entity-metric-label">Aliases</span>
            <strong>{aliases.length}</strong>
          </div>
        </div>
        <div className="entity-aliases">
          <span className="entity-aliases-label">Aliases</span>
          {aliases.length === 0 ? (
            <span className="entity-aliases-empty">No aliases</span>
          ) : (
            <div className="entity-alias-chips">
              {aliases.map((alias) => (
                <Chip static key={alias.aliasId} title={`from ${alias.source}`}>
                  {alias.aliasKind === 'email' ? '✉ ' : alias.aliasKind === 'name' ? '✦ ' : '⌂ '}
                  {alias.aliasValue}
                  {alias.source === 'manual' ? ' · added by hand' : ''}
                </Chip>
              ))}
            </div>
          )}
        </div>
      </header>

      {entity.kind === 'organisation' && spendByMonth.length > 0 && sanitized?.ok ? (
        <section className="entity-card">
          <GroupHeading tight>Spend by month</GroupHeading>
          <ChartBlock spec={sanitized.spec} />
        </section>
      ) : null}

      <section className="entity-card">
        <GroupHeading tight>Recent mail</GroupHeading>
        {entity.kind === 'person' ? (
          <div className="entity-person-summary">
            <div className="entity-metric">
              <span className="entity-metric-label">Last contact</span>
              <strong>{formatDateTime(lastContact?.occurredAt ?? null, timezone)}</strong>
            </div>
          </div>
        ) : null}
        {emailEvents.length === 0 ? (
          <EmptyState small>No emails yet</EmptyState>
        ) : (
          <ul className="entity-recent">
            {emailEvents.slice(0, 5).map((event: TimelineEvent) => (
              <li key={event.eventId} className="entity-recent-row">
                <span className="entity-recent-date">{formatDateTime(event.occurredAt, timezone)}</span>
                <span className="entity-recent-title">{event.title}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="entity-card">
        <GroupHeading tight>Timeline</GroupHeading>
        {eventCounts.length > 0 && (
          <div className="entity-kind-counts">
            {eventCounts.map((count) => (
              <Badge key={count.kind} tone="muted" pill>
                {count.kind === 'email.received' ? 'Email' : count.kind === 'calendar.event' ? 'Calendar' : 'Purchase'}:{' '}
                {count.count}
              </Badge>
            ))}
          </div>
        )}
        <EventList
          events={events}
          timezone={timezone}
          entityNames={entityNames}
          emptyText="No events yet"
        />
      </section>
    </Page>
  );
}
