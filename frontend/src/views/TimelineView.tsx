/**
 * @file frontend/src/views/TimelineView.tsx
 * @stamp 2026-11-05
 * @architectural-role Orchestrator — the Timeline specialist view and its entity hand-off
 * @description
 * Reverse-chronological events across every v0 source, filtered by kind and subject entity and
 * grouped by day in the deployment timezone. Fetching is explicit: the page loads, a manual Refresh
 * re-reads the projection, and Project now runs the deterministic projector first. Selecting an
 * entity opens the shared EntityView page; its Back action returns to this filtered timeline.
 *
 * No model writes any part of this page. The filters are plain selects and the layout is hard-coded
 * from reusable blocks, so the same structure can later be expressed as data without changing what
 * the page means.
 *
 * @api-declaration
 * TimelineView — props: apiKey.
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetches /v1/events, /v1/entities, /v1/events/project)
 *     state_ownership: [kind/entity filters, loaded events/entities, selected entity]
 *     external_io:     [Dibbler HTTP API]
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  getTimezone,
  listEntities,
  listEvents,
  projectEvents,
} from '../api/client';
import type { EntitySummary, EventKind, TimelineEvent } from '../api/types';
import EventList from '../components/events/EventList';
import EntityView from './EntityView';
import { Button, Page, Select } from '../ui';
import './TimelineView.css';

interface TimelineViewProps {
  apiKey: string | null;
}

const KIND_OPTIONS: { value: '' | EventKind; label: string }[] = [
  { value: '', label: 'All kinds' },
  { value: 'email.received', label: 'Email' },
  { value: 'calendar.event', label: 'Calendar' },
  { value: 'purchase', label: 'Purchase' },
];

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function TimelineView({ apiKey }: TimelineViewProps) {
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [entities, setEntities] = useState<EntitySummary[]>([]);
  const [kind, setKind] = useState<'' | EventKind>('');
  const [entityId, setEntityId] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [loading, setLoading] = useState(true);
  const [projecting, setProjecting] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tz, nextEntities, nextEvents] = await Promise.all([
        getTimezone(apiKey).catch(() => 'UTC'),
        listEntities(apiKey, { limit: 200 }),
        listEvents(apiKey, {
          limit: 200,
          ...(kind ? { kind } : {}),
          ...(entityId ? { entityId } : {}),
        }),
      ]);
      setTimezone(tz);
      setEntities(nextEntities);
      setEvents(nextEvents);
    } catch (err) {
      setError(errorMessage(err, 'could not load the timeline'));
    } finally {
      setLoading(false);
    }
  }, [apiKey, kind, entityId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const entityNames = useMemo(
    () => new Map(entities.map((entity) => [entity.entityId, entity.canonicalName])),
    [entities],
  );

  async function projectNow() {
    setProjecting(true);
    setError(null);
    setStatus('');
    try {
      const counts = await projectEvents(apiKey);
      setStatus(`Projected ${counts.events} event(s) from ${counts.entities} entity touch(es).`);
      await reload();
    } catch (err) {
      setError(errorMessage(err, 'projection failed'));
    } finally {
      setProjecting(false);
    }
  }

  if (selectedEntityId) {
    return (
      <EntityView
        apiKey={apiKey}
        entityId={selectedEntityId}
        onBack={() => setSelectedEntityId(null)}
      />
    );
  }

  return (
    <Page width="wide" className="timeline-view">
      <header className="timeline-head">
        <div>
          <h2 className="view-heading">Timeline</h2>
          <p className="timeline-subtitle">
            Everything that happened, newest first. Calendar, email and purchases in one projection.
          </p>
        </div>
        <div className="timeline-actions">
          <Button variant="quiet" onClick={() => void reload()} disabled={loading || projecting}>
            Refresh
          </Button>
          <Button variant="outline-create" onClick={() => void projectNow()} disabled={loading || projecting}>
            {projecting ? 'Projecting…' : 'Project now'}
          </Button>
        </div>
      </header>

      <div className="timeline-filters">
        <label className="timeline-filter">
          Kind
          <Select value={kind} onChange={(event) => setKind(event.target.value as '' | EventKind)}>
            {KIND_OPTIONS.map((option) => (
              <option key={option.value || 'all'} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="timeline-filter">
          Entity
          <Select value={entityId} onChange={(event) => setEntityId(event.target.value)}>
            <option value="">All entities</option>
            {entities.map((entity) => (
              <option key={entity.entityId} value={entity.entityId}>
                {entity.canonicalName} · {entity.kind === 'person' ? 'person' : 'organisation'}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {error && <div className="timeline-error">{error}</div>}
      {status && <p className="timeline-status">{status}</p>}

      <EventList
        events={events}
        timezone={timezone}
        entityNames={entityNames}
        onOpenEntity={setSelectedEntityId}
        emptyText={
          loading
            ? 'Loading events…'
            : 'No events yet. Use Project now to read the current calendar, email and purchase sources.'
        }
      />
    </Page>
  );
}
