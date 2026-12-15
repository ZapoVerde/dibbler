/**
 * @file plugins/checklists/src/updateChecklistTool.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the update_checklist RegisteredTool
 * @description
 * Partial update: only supplied fields change. Supplying items replaces the checklist's lines, but
 * reconciles by label first so an unchanged line keeps its item_id and therefore its completed
 * history for the current occurrence. Pausing is just active: false — no separate delete needed.
 *
 * @api-declaration
 * createUpdateChecklistTool() — returns the update_checklist RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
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

interface UpdateChecklistArgs {
  checklist_id: string;
  title?: string;
  days_of_week?: unknown;
  window?: unknown;
  between?: unknown;
  start_time?: unknown;
  end_time?: unknown;
  timezone?: string;
  active?: boolean;
  items?: string[];
}

interface ChecklistRow {
  checklist_id: string;
  title: string;
  days_of_week: number[];
  start_minute: number;
  end_minute: number;
  timezone: string;
  active: boolean;
}

interface ItemRow {
  item_id: string;
  label: string;
}

function isUpdateChecklistArgs(value: unknown): value is UpdateChecklistArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.checklist_id !== 'string' || v.checklist_id.trim() === '') return false;
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.trim() === '')) return false;
  if (v.timezone !== undefined && typeof v.timezone !== 'string') return false;
  if (v.active !== undefined && typeof v.active !== 'boolean') return false;
  if (v.items !== undefined && !Array.isArray(v.items)) return false;
  return true;
}

export function createUpdateChecklistTool(): RegisteredTool {
  return {
    definition: {
      name: 'update_checklist',
      description:
        'Update a personal checklist by id. Only supplied fields change. Supplying items replaces the ordered lines (matching an existing line by label keeps its completed state); active: false pauses it so it no longer deploys on the brief.',
      parameters: {
        type: 'object',
        properties: {
          checklist_id: { type: 'string', description: 'The checklist to update.' },
          title: { type: 'string', description: 'New title.' },
          days_of_week: {
            type: 'array',
            items: { type: 'string', enum: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
            description: 'Replacement days. An empty array means every day.',
          },
          window: {
            type: 'string',
            enum: ['morning', 'afternoon', 'evening', 'all_day'],
            description: 'Named time window; ignored when between or start_time/end_time are given.',
          },
          between: {
            type: 'string',
            description:
              'New wall-clock range, e.g. "0900-1400", "09:00 to 14:00", or "between 9am and 2pm". Equivalent to start_time and end_time.',
          },
          start_time: {
            type: 'string',
            description: 'New local start (inclusive); "09:00", "0900", and "9am" are accepted.',
          },
          end_time: {
            type: 'string',
            description:
              'New local end (exclusive); "14:00", "1400", and "2pm" are accepted. "24:00" is end of day.',
          },
          timezone: { type: 'string', description: 'New IANA zone.' },
          active: { type: 'boolean', description: 'false pauses the checklist; true resumes it.' },
          items: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replacement ordered item labels. Must contain at least one line.',
          },
        },
        required: ['checklist_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdateChecklistArgs(args)) {
        throw new Error('update_checklist requires a checklist_id; title and items cannot be blank');
      }

      const [existing] = await ctx.db.query<ChecklistRow>(
        `select checklist_id, title, days_of_week, start_minute, end_minute, timezone, active
           from checklists
          where checklist_id = $1 and user_id = $2`,
        [args.checklist_id, ctx.userId],
      );
      if (!existing) return { found: false, checklistId: args.checklist_id };

      const title = args.title?.trim() ?? existing.title;
      const days = args.days_of_week !== undefined ? parseDayList(args.days_of_week) : existing.days_of_week;

      let startMinute = existing.start_minute;
      let endMinute = existing.end_minute;
      if (args.start_time !== undefined || args.end_time !== undefined) {
        const start = args.start_time !== undefined ? parseClock(args.start_time) : startMinute;
        const end = args.end_time !== undefined ? parseClock(args.end_time) : endMinute;
        if (start === null || end === null) {
          throw new Error('start_time and end_time must be "HH:MM"');
        }
        startMinute = start;
        endMinute = end;
      } else if (args.between !== undefined) {
        const range = parseTimeRange(args.between);
        if (!range) {
          throw new Error('between must be one wall-clock range, e.g. "0900-1400" or "09:00 to 14:00"');
        }
        ({ startMinute, endMinute } = range);
      } else if (args.window !== undefined) {
        if (!isWindowPreset(args.window)) {
          throw new Error("window must be 'morning', 'afternoon', 'evening', or 'all_day'");
        }
        ({ startMinute, endMinute } = windowForPreset(args.window));
      }
      if (startMinute >= endMinute) throw new Error('start_time must be earlier than end_time');

      const timezone = args.timezone?.trim() || existing.timezone;
      if (!isValidTimezone(timezone)) throw new Error(`unknown timezone "${timezone}"`);

      await ctx.db.query(
        `update checklists
            set title = $1, days_of_week = $2::smallint[], start_minute = $3, end_minute = $4,
                timezone = $5, active = $6, updated_at = now()
          where checklist_id = $7 and user_id = $8`,
        [title, days, startMinute, endMinute, timezone, args.active ?? existing.active, args.checklist_id, ctx.userId],
      );

      if (args.items !== undefined) {
        const labels = normalizeItems(args.items);
        if (labels.length === 0) throw new Error('items cannot be empty; delete the checklist instead');
        const current = await ctx.db.query<ItemRow>(
          `select item_id, label
             from checklist_items
            where checklist_id = $1 and user_id = $2
            order by position, created_at`,
          [args.checklist_id, ctx.userId],
        );
        const unused = new Map<string, ItemRow[]>();
        for (const row of current) {
          const key = row.label.toLowerCase();
          const queue = unused.get(key) ?? [];
          queue.push(row);
          unused.set(key, queue);
        }

        for (const [position, label] of labels.entries()) {
          const match = unused.get(label.toLowerCase())?.shift();
          if (match) {
            await ctx.db.query(
              `update checklist_items set label = $1, position = $2 where item_id = $3 and user_id = $4`,
              [label, position, match.item_id, ctx.userId],
            );
          } else {
            await ctx.db.query(
              `insert into checklist_items (checklist_id, user_id, label, position)
               values ($1, $2, $3, $4)`,
              [args.checklist_id, ctx.userId, label, position],
            );
          }
        }

        for (const leftovers of unused.values()) {
          for (const row of leftovers) {
            await ctx.db.query(`delete from checklist_items where item_id = $1 and user_id = $2`, [
              row.item_id,
              ctx.userId,
            ]);
          }
        }
      }

      const updated = await readChecklist(ctx.db, ctx.userId, args.checklist_id);
      return updated ?? { found: true, checklistId: args.checklist_id };
    },
  };
}
