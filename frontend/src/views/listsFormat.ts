/**
 * @file frontend/src/views/listsFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — list constants and item derivations for ListsView
 * @description
 * The priority vocabulary and the four small derivations ListsView's render tree needs: a date
 * trimmed for <input type="date">, the one-line attribution shown under a shared item, and the
 * grouping of items by section. Nothing here fetches, stores, or mutates: every export is input
 * in, a constant or derived value out, so the view and its presentational children share one
 * definition without dragging state or IO into either.
 *
 * @api-declaration
 * PRIORITIES — the priorities a list item can hold, in display order.
 * toDateInputValue(iso) — "YYYY-MM-DD" for a date input, or '' when absent.
 * attributionFor(item, viewerId) — the muted added/ticked line, empty when it tells the viewer nothing.
 * groupBySection(items) — items bucketed by section (absent section = ''), insertion-ordered.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ListItem, ListItemPriority } from '../api/types';

export const PRIORITIES: ListItemPriority[] = ['P1', 'P2', 'P3'];

// <input type="date"> wants/returns "YYYY-MM-DD"; dueAt is a full ISO timestamp. Truncating loses
// time-of-day on round-trip, same tradeoff TodayAgenda's isoDateInZone accepts elsewhere in this
// app — a due *date* is the common case, not a due time.
export function toDateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}

/** One muted line under a shared item, and only when it tells the viewer something they don't
 *  already know: their own add/tick is noise, and a private list shows no attribution at all. */
export function attributionFor(item: ListItem, viewerId: string | null): string {
  const parts: string[] = [];
  if (item.addedBy && item.addedBy !== viewerId && item.addedByName) {
    parts.push(`Added by ${item.addedByName}`);
  }
  if (item.status === 'done' && item.completedBy && item.completedBy !== viewerId && item.completedByName) {
    parts.push(`Ticked by ${item.completedByName}`);
  }
  return parts.join(' · ');
}

export function groupBySection(items: ListItem[]): Map<string, ListItem[]> {
  const bySection = new Map<string, ListItem[]>();
  for (const item of items) {
    const section = item.section ?? '';
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section)!.push(item);
  }
  return bySection;
}
