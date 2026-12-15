/**
 * @file frontend/src/components/checklists/checklistDisplay.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — checklist day/window labels and form presets
 * @description
 * The wire format stores explicit minutes, while the UI edits either a named window (morning,
 * afternoon, evening, all day) or custom times. These helpers keep that translation out of both
 * the management view and the daily-brief widget, so a preset or day label is defined once.
 *
 * @api-declaration
 * DAY_OPTIONS — Sunday..Saturday chips
 * WINDOW_OPTIONS — named windows offered in the editor
 * daysLabel(days), timeLabel(start, end), scheduleLabel(days, start, end)
 * inferWindow(start, end) — preset matching the times, else 'custom'
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const DAY_OPTIONS = [
  { day: 0, key: 'sun', label: 'Sun' },
  { day: 1, key: 'mon', label: 'Mon' },
  { day: 2, key: 'tue', label: 'Tue' },
  { day: 3, key: 'wed', label: 'Wed' },
  { day: 4, key: 'thu', label: 'Thu' },
  { day: 5, key: 'fri', label: 'Fri' },
  { day: 6, key: 'sat', label: 'Sat' },
] as const;

export type ChecklistWindow = 'morning' | 'afternoon' | 'evening' | 'all_day';

export const WINDOW_OPTIONS: { key: ChecklistWindow; label: string }[] = [
  { key: 'morning', label: 'Morning (06:00–12:00)' },
  { key: 'afternoon', label: 'Afternoon (12:00–17:00)' },
  { key: 'evening', label: 'Evening (17:00–22:00)' },
  { key: 'all_day', label: 'All day' },
];

const PRESETS: Record<ChecklistWindow, { start: string; end: string }> = {
  morning: { start: '06:00', end: '12:00' },
  afternoon: { start: '12:00', end: '17:00' },
  evening: { start: '17:00', end: '22:00' },
  all_day: { start: '00:00', end: '24:00' },
};

export function windowTimes(window: ChecklistWindow): { start: string; end: string } {
  return PRESETS[window];
}

export function inferWindow(start: string, end: string): ChecklistWindow | 'custom' {
  const match = (Object.entries(PRESETS) as [ChecklistWindow, { start: string; end: string }][]).find(
    ([, times]) => times.start === start && times.end === end,
  );
  return match ? match[0] : 'custom';
}

export function daysLabel(days: number[]): string {
  if (days.length === 0) return 'Every day';
  return DAY_OPTIONS.filter((option) => days.includes(option.day))
    .map((option) => option.label)
    .join(', ');
}

export function timeLabel(start: string, end: string): string {
  if (start === '00:00' && end === '24:00') return 'All day';
  return `${start}–${end}`;
}

export function scheduleLabel(days: number[], start: string, end: string): string {
  return `${daysLabel(days)} · ${timeLabel(start, end)}`;
}

/** One line per line, trimmed, blanks dropped — the editor's textarea format. */
export function parseItemLines(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}
