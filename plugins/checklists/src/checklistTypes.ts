/**
 * @file plugins/checklists/src/checklistTypes.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — checklist row shapes and day/time vocabulary
 * @description
 * Shared shapes and parsing for the personal-checklist tools and the read path. Day names are the
 * wire format (the LLM and the UI both say "wed"), while the database stores 0=Sunday .. 6=Saturday
 * smallints; keeping that translation in one place stops the tools drifting on what "Monday" means.
 *
 * An empty day list means every day. Times are minutes after local midnight, with 1440 allowed as
 * "end of day" so an all-day window needs no special case.
 *
 * @api-declaration
 * DAY_KEYS — Sunday..Saturday wire keys
 * parseDayList(value) — normalizes day names/numbers to a sorted unique 0..6 array
 * parseClock(value) — "06:00", "0600", "6am", or "24:00" to minutes; null when malformed
 * parseTimeRange(value) — "0900-1400", "09:00 to 14:00", or "between 9am and 2pm"
 * formatClock(minutes) — minutes back to "HH:MM"
 * isWindowPreset(value), windowForPreset(value) — the four named windows
 * isValidTimezone(value) — whether Intl accepts an IANA zone
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type DayKey = (typeof DAY_KEYS)[number];

export const WINDOW_PRESETS = ['morning', 'afternoon', 'evening', 'all_day'] as const;
export type WindowPreset = (typeof WINDOW_PRESETS)[number];

export interface ChecklistItemRecord {
  itemId: string;
  label: string;
  position: number;
  done: boolean;
}

export interface ChecklistRecord {
  checklistId: string;
  title: string;
  /** 0=Sunday .. 6=Saturday; empty means every day. */
  daysOfWeek: number[];
  /** "HH:MM", minutes after local midnight. End is exclusive; "24:00" is end of day. */
  startTime: string;
  endTime: string;
  timezone: string;
  active: boolean;
  /** True only while the current local day/time falls inside this checklist's window. */
  activeNow: boolean;
  /** The checklist's local date this read is anchored to; completions are keyed by it. */
  occurrenceDate: string;
  items: ChecklistItemRecord[];
}

const DAY_LOOKUP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

export function parseDayList(value: unknown): number[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('days_of_week must be an array of day names');
  const days = new Set<number>();
  for (const entry of value) {
    if (typeof entry === 'number' && Number.isInteger(entry) && entry >= 0 && entry <= 6) {
      days.add(entry);
      continue;
    }
    if (typeof entry === 'string') {
      const key = entry.trim().toLowerCase();
      if (key === 'daily' || key === 'everyday' || key === 'every day') return [];
      const day = DAY_LOOKUP[key];
      if (day === undefined) throw new Error(`unknown day "${entry}": use sun..sat or a full day name`);
      days.add(day);
      continue;
    }
    throw new Error('days_of_week entries must be day names');
  }
  return [...days].sort((a, b) => a - b);
}

export function parseClock(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;

  // Colon form (09:00), compact 24-hour form (0900 / 900), or hour-only form (9am / 9).
  const colon = /^(\d{1,2}):(\d{2})(am|pm)?$/.exec(text);
  const compact = colon ? null : /^(\d{1,2})(\d{2})(am|pm)?$/.exec(text);
  const hourOnly = colon || compact ? null : /^(\d{1,2})(am|pm)?$/.exec(text);
  let hour: number;
  let minute: number;
  let meridiem: string | undefined;
  if (colon) {
    hour = Number(colon[1]);
    minute = Number(colon[2]);
    meridiem = colon[3];
  } else if (compact) {
    hour = Number(compact[1]);
    minute = Number(compact[2]);
    meridiem = compact[3];
  } else if (hourOnly) {
    hour = Number(hourOnly[1]);
    minute = 0;
    meridiem = hourOnly[2];
  } else {
    return null;
  }
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
  } else if (hour === 24 && minute === 0) {
    return 1440;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** Reads one wall-clock range as the LLM might phrase it: "0900-1400", "09:00 to 14:00",
 *  "between 9am and 2pm". Returns null when the string is not exactly two parsable times. */
export function parseTimeRange(value: unknown): { startMinute: number; endMinute: number } | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase().replace(/^between\s+/, '');
  const parts = text
    .split(/\s*(?:-|–|—|\bto\b|\buntil\b|\band\b)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const startMinute = parseClock(parts[0]);
  const endMinute = parseClock(parts[1]);
  if (startMinute === null || endMinute === null) return null;
  return { startMinute, endMinute };
}

export function formatClock(minutes: number): string {
  if (minutes === 1440) return '24:00';
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function isWindowPreset(value: unknown): value is WindowPreset {
  return typeof value === 'string' && (WINDOW_PRESETS as readonly string[]).includes(value);
}

export function windowForPreset(preset: WindowPreset): { startMinute: number; endMinute: number } {
  switch (preset) {
    case 'morning':
      return { startMinute: 6 * 60, endMinute: 12 * 60 };
    case 'afternoon':
      return { startMinute: 12 * 60, endMinute: 17 * 60 };
    case 'evening':
      return { startMinute: 17 * 60, endMinute: 22 * 60 };
    case 'all_day':
      return { startMinute: 0, endMinute: 1440 };
  }
}

/** Trims, drops blanks, and de-duplicates case-insensitively while preserving the caller's order. */
export function normalizeItems(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('items must be an array of strings');
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') throw new Error('items entries must be strings');
    const label = entry.trim().replace(/\s+/g, ' ');
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(label);
  }
  return items;
}

export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
