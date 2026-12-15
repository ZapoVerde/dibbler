/**
 * @file frontend/src/components/events/EventList.tsx
 * @stamp 2026-11-05
 * @architectural-role Pure Presentation — reverse-chronological events grouped by household-local day
 * @description
 * One display block shared by the Timeline view and an entity page. It does not fetch, filter, or
 * decide which events matter; it renders exactly the events it is given, grouped by the day those
 * instants fall on in the deployment timezone. Payload rendering is per-kind and deliberately plain:
 * sender for email, location for calendar, amount for purchase. No model-authored layouts.
 *
 * @api-declaration
 * EventList — props: events, timezone, entityNames?, onOpenEntity?, emptyText?
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out; reads Intl only)
 *     state_ownership: []
 *     external_io:     []
 */

import { useMemo } from 'react';
import type { TimelineEvent } from '../../api/types';
import { Badge, EmptyState, GroupHeading, GroupList } from '../../ui';
import './EventList.css';

const KIND_LABEL: Record<TimelineEvent['kind'], string> = {
  'email.received': 'Email',
  'calendar.event': 'Calendar',
  purchase: 'Purchase',
};

function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatDay(isoDay: string): string {
  return new Date(`${isoDay}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatTime(instant: string, timeZone: string): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });
}

function payloadString(event: TimelineEvent, key: string): string | null {
  const value = event.payload[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function payloadAmount(event: TimelineEvent): string | null {
  const raw = event.payload.printed_total ?? event.payload.computed_sum;
  if (raw === null || raw === undefined) return null;
  const amount = Number(raw);
  if (!Number.isFinite(amount)) return null;
  const currency = payloadString(event, 'currency') ?? '';
  return `${currency ? `${currency} ` : ''}${amount.toFixed(2)}`;
}

function detailLine(event: TimelineEvent): string | null {
  if (event.kind === 'email.received') {
    const sender = payloadString(event, 'sender');
    const category = payloadString(event, 'category');
    return [sender, category?.replaceAll('_', ' ')].filter(Boolean).join(' · ') || null;
  }
  if (event.kind === 'calendar.event') {
    if (event.payload.all_day === true) return 'All day';
    const location = payloadString(event, 'location');
    return location ? `At ${location}` : null;
  }
  const amount = payloadAmount(event);
  const merchant = payloadString(event, 'merchant');
  return [merchant, amount].filter(Boolean).join(' · ') || null;
}

interface EventListProps {
  events: TimelineEvent[];
  timezone: string;
  /** Optional id -> canonical name map so an event can link to its subject. */
  entityNames?: Map<string, string>;
  onOpenEntity?: (entityId: string) => void;
  emptyText?: string;
}

export default function EventList({
  events,
  timezone,
  entityNames,
  onOpenEntity,
  emptyText = 'No events yet',
}: EventListProps) {
  const groups = useMemo(() => {
    const byDay = new Map<string, TimelineEvent[]>();
    for (const event of events) {
      const key = dayKey(new Date(event.occurredAt), timezone);
      const list = byDay.get(key) ?? [];
      list.push(event);
      byDay.set(key, list);
    }
    return [...byDay.entries()];
  }, [events, timezone]);

  if (events.length === 0) return <EmptyState>{emptyText}</EmptyState>;

  return (
    <div className="event-list">
      {groups.map(([day, dayEvents]) => (
        <section key={day} className="event-day">
          <GroupHeading tight>{formatDay(day)}</GroupHeading>
          <GroupList className="group-list--spaced">
            {dayEvents.map((event) => {
              const detail = detailLine(event);
              const entityName = event.subjectEntityId ? entityNames?.get(event.subjectEntityId) : undefined;
              return (
                <li key={event.eventId} className="event-row">
                  <span className="event-time">{formatTime(event.occurredAt, timezone)}</span>
                  <div className="event-main">
                    <div className="event-title-line">
                      <Badge tone={event.kind === 'purchase' ? 'success' : 'muted'}>{KIND_LABEL[event.kind]}</Badge>
                      <span className="event-title">{event.title}</span>
                    </div>
                    {detail && <span className="event-detail">{detail}</span>}
                    {entityName && onOpenEntity && event.subjectEntityId && (
                      <button
                        type="button"
                        className="event-entity-link"
                        onClick={() => onOpenEntity(event.subjectEntityId!)}
                      >
                        {entityName}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </GroupList>
        </section>
      ))}
    </div>
  );
}
