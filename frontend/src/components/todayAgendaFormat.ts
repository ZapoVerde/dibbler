/**
 * @file frontend/src/components/todayAgendaFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — renders a day's event time and resolves "today" in the deployment zone
 * @description
 * The two derivations TodayAgenda used to define beside its fetch: turning a calendar event into the
 * time label the agenda shows, and turning an instant into the deployment-local YYYY-MM-DD date the
 * schedule query is keyed on. Both are input-in/string-out; neither reads the clock or the network,
 * so the caller passes the Date and the timezone it wants.
 *
 * isoDateInZone deliberately does not use toISOString() (always UTC) or the browser's local date
 * (wrong for anyone viewing from outside the workspace's timezone). It formats with the deployment
 * timezone, matching the date getCalendarScheduleTool.ts resolves server-side for its own default
 * range.
 *
 * @api-declaration
 * formatTime(event) — "All day" for all-day events, otherwise the locale hour and minute
 * isoDateInZone(date, timeZone) — the date as YYYY-MM-DD in the supplied IANA timezone
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { CalendarEvent } from '../api/types';

export function formatTime(event: CalendarEvent): string {
  if (event.allDay) return 'All day';
  return new Date(event.startTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// Household-local "today", not the browser's own date — toISOString() is always UTC, and even a
// browser-local date would be wrong for anyone viewing from outside the workspace's timezone. The
// same date getCalendarScheduleTool.ts resolves server-side for its own default range.
export function isoDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
