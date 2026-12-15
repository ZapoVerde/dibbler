/**
 * @file frontend/src/components/settings/integrationDrafts.ts
 * @stamp 2026-10-28
 * @architectural-role Pure Function — draft shapes and converters for the Integrations view
 * @description
 * Each integration's admin response is flattened into a string draft the form controls can edit
 * (null becomes ''), and flipped back only at save time. Keeping this out of the view makes the
 * "null means unset" rule one obvious place instead of three inline ternaries.
 *
 * @api-declaration
 * CalendarDraft, GoogleDraft — the editable shapes.
 * emptyCalendar/emptyGoogle — initial drafts before load.
 * calendarDraftFrom/googleDraftFrom — response -> draft.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { CalendarSettings, GoogleCalendarSettings } from '../../api/types';

export interface CalendarDraft {
  ownerUserId: string;
  maskWorkCalendar: boolean;
}

export interface GoogleDraft {
  clientId: string;
}

export const emptyCalendar: CalendarDraft = { ownerUserId: '', maskWorkCalendar: false };
export const emptyGoogle: GoogleDraft = { clientId: '' };

export function calendarDraftFrom(settings: CalendarSettings): CalendarDraft {
  return { ownerUserId: settings.ownerUserId ?? '', maskWorkCalendar: settings.maskWorkCalendar };
}

export function googleDraftFrom(settings: GoogleCalendarSettings): GoogleDraft {
  return { clientId: settings.clientId ?? '' };
}
