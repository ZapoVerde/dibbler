/**
 * @file frontend/src/api/types/calendar.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written response shapes for the calendar and its settings
 * @description
 * The wire shapes for the calendar tool (plugins/calendar) and the one admin calendar setting
 * the client reads. `CalendarVisibility` is the outbound-push switch: a private event never
 * reaches Google, and `linkedListItemId`/`linkedNoteId` point back to a promoted item or note.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * CalendarSource, CalendarVisibility — where an event came from, and whether it syncs out
 * CalendarEvent, CreateCalendarEventResult — a schedule row and the create-tool result
 *   (created:false when an existing linked event was reused)
 * CalendarSettings — the owner/masking setting returned by the admin server
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// plugins/calendar/src/getCalendarScheduleTool.ts / createCalendarEventTool.ts
export type CalendarSource = 'cozi' | 'outlook' | 'google' | 'native';

// db/migrations/0025_calendar_links_visibility.sql — 'private' skips the outbound Google push,
// 'shared' pushes as before; linkedListItemId/linkedNoteId point back to a promoted list item/note
// and are set once at creation, never kept in sync afterward.
export type CalendarVisibility = 'private' | 'shared';

export interface CalendarEvent {
  eventId: string;
  source: CalendarSource;
  colorCode: string;
  isReadOnly: boolean;
  label: string;
  title: string;
  description: string | null;
  location: string | null;
  startTime: string;
  endTime: string;
  allDay: boolean;
  assignedMembers: string[];
  visibility: CalendarVisibility;
  linkedListItemId: string | null;
  linkedNoteId: string | null;
}

// plugins/calendar/src/createCalendarEventTool.ts's return shape — created:false when a
// linked_list_item_id/linked_note_id create request found an existing linked event and reused it
// instead of making a duplicate.
export interface CreateCalendarEventResult {
  eventId: string;
  source: CalendarSource;
  colorCode: string;
  isReadOnly: boolean;
  label: string;
  title: string;
  startTime: string;
  endTime: string;
  visibility: CalendarVisibility;
  linkedListItemId: string | null;
  linkedNoteId: string | null;
  created: boolean;
}

// orchestrator/src/server/adminServer.ts getCalendarSettings()
export interface CalendarSettings {
  ownerUserId: string | null;
  maskWorkCalendar: boolean;
}
