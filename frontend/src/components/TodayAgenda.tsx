/**
 * @file frontend/src/components/TodayAgenda.tsx
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — loads today's household-local calendar events and renders the agenda glance
 * @description
 * The read-only card a blank tab shows above the type picker: a same-day glance so opening a new tab
 * answers "what's today look like" without first choosing Calendar. On mount it reads the deployment
 * timezone, resolves today's date in that zone, then calls get_calendar_schedule with the same date
 * as start and end. It deliberately does not edit events; that still happens from the Calendar tab.
 *
 * The non-obvious rule is the date: "today" is household-local, not the browser's own — the date is
 * resolved by isoDateInZone in todayAgendaFormat because toISOString() is UTC and a browser-local
 * date is wrong for anyone viewing from another timezone. While loading or after an error the
 * component renders null rather than a spinner or banner, because a picker still works with no data
 * and this card must never block it.
 *
 * The events, loading flag and error are local to this card's fetch; this file owns no data the
 * rest of the app reads. Time formatting and date resolution live in todayAgendaFormat.
 *
 * @api-declaration
 * default export TodayAgenda({ apiKey }) — fetches and renders today's events; renders nothing until loaded or on error
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetches the deployment timezone and the calendar schedule on mount)
 *     state_ownership: []
 *     external_io:     [/v1/timezone, /v1/tools/get_calendar_schedule]
 */
import { useEffect, useState } from 'react';
import { ApiError, callTool, getTimezone } from '../api/client';
import type { CalendarEvent } from '../api/types';
import { SectionLabel, SourceDot } from '../ui';
import './TodayAgenda.css';
import { formatTime, isoDateInZone } from './todayAgendaFormat';

interface TodayAgendaProps {
  apiKey: string | null;
}

// What a blank tab shows above the type picker — a same-day glance so opening a new tab answers
// "what's today look like" without having to go pick Calendar first. Read-only: editing still
// happens from the Calendar tab itself.
export default function TodayAgenda({ apiKey }: TodayAgendaProps) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getTimezone(apiKey)
      .then((timezone) => {
        const today = isoDateInZone(new Date(), timezone);
        return callTool<CalendarEvent[]>('get_calendar_schedule', { start_date: today, end_date: today }, apiKey);
      })
      .then(setEvents)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'failed to load today'))
      .finally(() => setLoading(false));
  }, [apiKey]);

  if (loading || error) return null; // a picker still works with no data — never block on this

  return (
    <div className="today-agenda">
      <SectionLabel as="h3">Today</SectionLabel>
      {events.length === 0 ? (
        <p className="today-agenda-empty">Nothing scheduled today.</p>
      ) : (
        <ul>
          {events.map((event) => (
            <li key={event.eventId} className="today-agenda-event">
              <SourceDot color={event.colorCode} title={event.label} />
              <span className="today-agenda-time">{formatTime(event)}</span>
              <span className="today-agenda-title">{event.title}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
