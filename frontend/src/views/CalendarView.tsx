/**
 * @file frontend/src/views/CalendarView.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the loaded calendar events, the visible date range, and the add-event form drafts
 * @description
 * The /calendar route's stateful owner. It resolves the deployment timezone, loads the current
 * seven-day schedule through api/client, creates events, toggles an event's shared/private
 * visibility, and holds the one copy of the visible range, the expanded-event/linked-note
 * selection, and the add-event form drafts. The pure date arithmetic and day grouping live in
 * calendarViewFormat.ts; this file is state, effects, the calls that refresh that state, and the
 * rendering of the agenda and its inline note editor.
 *
 * The visible window is anchored to the deployment zone, not the browser's, and the seven-day span
 * matches getCalendarScheduleTool.ts's default range. A private event stays local (never synced to
 * Google); read-only events cannot be toggled. These are server-side rules the view only reflects.
 *
 * @api-declaration
 * CalendarView — the /calendar route; takes the API key and renders the agenda plus add-event form.
 * @contract
 *   assertions:
 *     purity:          impure (loads events and mutates them through api/client)
 *     state_ownership: [loaded events, timezone, visible range, add-event drafts, expanded event id, open linked note id, loading/error]
 *     external_io:     [api/client]
 */

import { useEffect, useState } from 'react';
import { ApiError, callTool, getTimezone } from '../api/client';
import type { CalendarEvent } from '../api/types';
import NoteEditor from '../components/notes/NoteEditor';
import { Badge, Button, EmptyState, GroupHeading, GroupList, Input, Page, SourceDot, StickyForm } from '../ui';
import { addDays, buildDayGroups, formatDayHeading, formatTime, isoDateInZone, zonedDateTimeToInstant } from './calendarViewFormat';
import './CalendarView.css';

interface CalendarViewProps {
  apiKey: string | null;
}

const VISIBLE_DAYS = 7; // matches getCalendarScheduleTool.ts's own default range (today through +6)

export default function CalendarView({ apiKey }: CalendarViewProps) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timezone, setTimezone] = useState('UTC');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');

  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');

  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [openLinkedNoteId, setOpenLinkedNoteId] = useState<string | null>(null);

  async function reload(startDate: string, endDate: string) {
    setLoading(true);
    setError(null);
    try {
      setEvents(await callTool<CalendarEvent[]>('get_calendar_schedule', { start_date: startDate, end_date: endDate }, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load calendar');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    (async () => {
      const tz = await getTimezone(apiKey).catch(() => 'UTC');
      const start = isoDateInZone(new Date(), tz);
      const end = addDays(start, VISIBLE_DAYS - 1);
      setTimezone(tz);
      setRangeStart(start);
      setRangeEnd(end);
      await reload(start, end);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addEvent() {
    if (!title.trim() || !date || !startTime || !endTime) return;
    setError(null);
    try {
      await callTool(
        'create_calendar_event',
        {
          title: title.trim(),
          // The typed wall clock is household-zone, so it is interpreted in that zone — not the
          // browser's, which would shift the stored instant whenever the two differ.
          start_time: zonedDateTimeToInstant(date, startTime, timezone),
          end_time: zonedDateTimeToInstant(date, endTime, timezone),
        },
        apiKey,
      );
      setTitle('');
      await reload(rangeStart, rangeEnd);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add event');
    }
  }

  async function toggleVisibility(event: CalendarEvent) {
    setError(null);
    try {
      await callTool('update_calendar_event', { event_id: event.eventId, visibility: event.visibility === 'shared' ? 'private' : 'shared' }, apiKey);
      await reload(rangeStart, rangeEnd);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update event visibility');
    }
  }

  const grouped = rangeStart && rangeEnd ? buildDayGroups(events, timezone, rangeStart, rangeEnd) : new Map<string, CalendarEvent[]>();

  return (
    <Page>
      {error && <div className="error-banner">{error}</div>}

      {loading && events.length === 0 && <EmptyState>Loading…</EmptyState>}

      {!loading &&
        [...grouped.entries()].map(([isoDay, dayEvents]) => (
          <section key={isoDay} className="day-group">
            <GroupHeading tight>{formatDayHeading(isoDay)}</GroupHeading>
            {dayEvents.length === 0 ? (
              <p className="empty-day">Nothing scheduled.</p>
            ) : (
              <GroupList className="group-list--spaced">
                {dayEvents.map((event) => {
                  const isExpanded = expandedEventId === event.eventId;
                  return (
                    <li key={event.eventId} className="calendar-event-group">
                      <button
                        type="button"
                        className="calendar-event"
                        onClick={() => setExpandedEventId(isExpanded ? null : event.eventId)}
                      >
                        <SourceDot color={event.colorCode} title={event.label} />
                        <span className="event-time">{formatTime(event)}</span>
                        <span className="event-title">{event.title}</span>
                        {event.location && <span className="event-location">{event.location}</span>}
                        {event.visibility === 'private' && (
                          <Badge tone="muted" title="Not synced to Google Calendar">
                            🔒 private
                          </Badge>
                        )}
                        {event.isReadOnly && (
                          <span className="read-only-badge" title={`Synced from ${event.label} (read-only)`}>
                            🔒
                          </span>
                        )}
                      </button>
                      {isExpanded && (
                        <div className="calendar-event-details">
                          {event.description && <p className="event-description">{event.description}</p>}
                          {event.assignedMembers.length > 0 && <p className="event-members">For: {event.assignedMembers.join(', ')}</p>}
                          {!event.isReadOnly && (
                            <button type="button" className="visibility-toggle" onClick={() => toggleVisibility(event)}>
                              {event.visibility === 'shared' ? 'Make private (stop syncing to Google)' : 'Share (sync to Google)'}
                            </button>
                          )}
                          {event.linkedNoteId && (
                            <button
                              type="button"
                              className="linked-note-toggle"
                              onClick={() => setOpenLinkedNoteId(openLinkedNoteId === event.linkedNoteId ? null : event.linkedNoteId)}
                            >
                              🔗 {openLinkedNoteId === event.linkedNoteId ? 'Hide linked note' : 'Open linked note'}
                            </button>
                          )}
                          {event.linkedListItemId && <p className="linked-item-note">🔗 Linked to a list item</p>}
                          {event.linkedNoteId && openLinkedNoteId === event.linkedNoteId && (
                            <div className="linked-note-editor">
                              <NoteEditor apiKey={apiKey} noteId={event.linkedNoteId} />
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </GroupList>
            )}
          </section>
        ))}

      <StickyForm
        wrap
        onSubmit={(e) => {
          e.preventDefault();
          addEvent();
        }}
      >
        <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Event title" />
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        <Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
        <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
        <Button type="submit" variant="create">
          Add
        </Button>
      </StickyForm>
    </Page>
  );
}
