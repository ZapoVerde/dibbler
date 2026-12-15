/**
 * @file plugins/checklists/src/createChecklistTool.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the create_checklist RegisteredTool
 * @description
 * Creates the whole reusable template in one call: title, days, time window, and ordered items. A
 * named window ("morning") is expanded here rather than stored, so the row always carries explicit
 * minutes and the read path never has to interpret a preset. The timezone defaults to the
 * workspace's own setting; a checklist copies it at creation so later household-timezone changes
 * do not silently move an existing schedule.
 *
 * @api-declaration
 * createCreateChecklistTool(settings) — returns the create_checklist RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session; settings read for the default zone)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), orchestrator settings]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { DEFAULT_HOUSEHOLD_TIMEZONE } from '@dibbler/orchestrator/settings';
import { readChecklist } from './checklistRead.js';
import {
  isWindowPreset,
  isValidTimezone,
  normalizeItems,
  parseClock,
  parseDayList,
  parseTimeRange,
  windowForPreset,
} from './checklistTypes.js';

interface CreateChecklistArgs {
  title: string;
  items: string[];
  days_of_week?: unknown;
  window?: unknown;
  between?: unknown;
  start_time?: unknown;
  end_time?: unknown;
  timezone?: string;
  active?: boolean;
}

function isCreateChecklistArgs(value: unknown): value is CreateChecklistArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.title !== 'string' || v.title.trim() === '') return false;
  if (!Array.isArray(v.items)) return false;
  if (v.timezone !== undefined && typeof v.timezone !== 'string') return false;
  if (v.active !== undefined && typeof v.active !== 'boolean') return false;
  return true;
}

function resolveWindow(args: CreateChecklistArgs): { startMinute: number; endMinute: number } {
  if (args.start_time !== undefined || args.end_time !== undefined) {
    const startMinute = parseClock(args.start_time);
    const endMinute = parseClock(args.end_time);
    if (startMinute === null || endMinute === null) {
      throw new Error('start_time and end_time must both be "HH:MM" when either is given');
    }
    if (startMinute >= endMinute) throw new Error('start_time must be earlier than end_time');
    return { startMinute, endMinute };
  }
  if (args.between !== undefined) {
    const range = parseTimeRange(args.between);
    if (!range) {
      throw new Error('between must be one wall-clock range, e.g. "0900-1400" or "09:00 to 14:00"');
    }
    if (range.startMinute >= range.endMinute) throw new Error('the start time must be earlier than the end time');
    return range;
  }
  if (args.window !== undefined) {
    if (!isWindowPreset(args.window)) {
      throw new Error("window must be 'morning', 'afternoon', 'evening', or 'all_day'");
    }
    return windowForPreset(args.window);
  }
  return windowForPreset('all_day');
}

type OrchestratorSettingsStore = PluginDeps['settings'];

export function createCreateChecklistTool(settings: OrchestratorSettingsStore): RegisteredTool {
  return {
    definition: {
      name: 'create_checklist',
      description:
        'Create a reusable personal checklist that appears on the daily brief only during its scheduled day(s) and time window, then disappears. Use this for recurring routines ("every Wednesday morning: take medication, pack the sports kit and shoes, fill the water bottles"). Days default to every day; times default to the whole day. A named window (morning/afternoon/evening/all_day) is shorthand for explicit start/end times.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title, e.g. "Wednesday morning".' },
          items: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: 'The checklist lines, in order.',
          },
          days_of_week: {
            type: 'array',
            items: { type: 'string', enum: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
            description: 'Days the checklist deploys. Omit or leave empty for every day.',
          },
          window: {
            type: 'string',
            enum: ['morning', 'afternoon', 'evening', 'all_day'],
            description:
              'Named time window; ignored when start_time/end_time or between are given. Defaults to all_day.',
          },
          between: {
            type: 'string',
            description:
              'Optional wall-clock range, e.g. "0900-1400", "09:00 to 14:00", or "between 9am and 2pm". Equivalent to setting start_time and end_time.',
          },
          start_time: {
            type: 'string',
            description: 'Optional local start (inclusive); "09:00", "0900", and "9am" are all accepted.',
          },
          end_time: {
            type: 'string',
            description:
              'Optional local end (exclusive); "14:00", "1400", and "2pm" are accepted. "24:00" is end of day.',
          },
          timezone: { type: 'string', description: 'Optional IANA zone; defaults to the deployment timezone.' },
          active: { type: 'boolean', description: 'Defaults to true. False creates it paused.' },
        },
        required: ['title', 'items'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateChecklistArgs(args)) {
        throw new Error('create_checklist requires a non-empty title and an items array');
      }
      const title = args.title.trim();
      const items = normalizeItems(args.items);
      if (items.length === 0) throw new Error('create_checklist requires at least one item');
      const days = parseDayList(args.days_of_week);
      const { startMinute, endMinute } = resolveWindow(args);

      let timezone = args.timezone?.trim() ?? '';
      if (!timezone) timezone = (await settings.get('workspace_timezone')) ?? DEFAULT_HOUSEHOLD_TIMEZONE;
      if (!isValidTimezone(timezone)) throw new Error(`unknown timezone "${timezone}"`);

      const [row] = await ctx.db.query<{ checklist_id: string }>(
        `insert into checklists (user_id, title, days_of_week, start_minute, end_minute, timezone, active)
         values ($1, $2, $3::smallint[], $4, $5, $6, $7)
         returning checklist_id`,
        [ctx.userId, title, days, startMinute, endMinute, timezone, args.active ?? true],
      );

      for (const [position, label] of items.entries()) {
        await ctx.db.query(
          `insert into checklist_items (checklist_id, user_id, label, position)
           values ($1, $2, $3, $4)`,
          [row!.checklist_id, ctx.userId, label, position],
        );
      }

      const created = await readChecklist(ctx.db, ctx.userId, row!.checklist_id);
      return created ?? { checklistId: row!.checklist_id, title, items };
    },
  };
}
