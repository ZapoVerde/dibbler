/**
 * @file plugins/checklists/src/completeChecklistItemTool.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the complete_checklist_item RegisteredTool
 * @description
 * Ticks or unticks one line for the current occurrence only. The occurrence date comes from the
 * checklist's own timezone, never the browser's or UTC, so a tick near midnight lands on the same
 * day the brief is showing. Because completions are keyed by (item, occurrence_date), next week's
 * Wednesday starts unchecked with no reset job.
 *
 * @api-declaration
 * createCompleteChecklistItemTool() — returns the complete_checklist_item RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { localParts } from './checklistSchedule.js';

interface ItemLookupRow {
  item_id: string;
  timezone: string;
}

export function createCompleteChecklistItemTool(): RegisteredTool {
  return {
    definition: {
      name: 'complete_checklist_item',
      description:
        'Tick or untick one personal-checklist line for the current occurrence. Defaults to completed: true; pass false to undo. The tick resets automatically on the checklist\'s next occurrence (next day, or next scheduled weekday).',
      parameters: {
        type: 'object',
        properties: {
          item_id: { type: 'string', description: 'The checklist item to tick.' },
          completed: { type: 'boolean', description: 'Defaults to true. False unticks it.' },
        },
        required: ['item_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const itemId = (args as { item_id?: unknown }).item_id;
      const completed = (args as { completed?: unknown }).completed ?? true;
      if (typeof itemId !== 'string' || itemId.trim() === '' || typeof completed !== 'boolean') {
        throw new Error('complete_checklist_item requires an item_id and an optional boolean completed');
      }

      const [item] = await ctx.db.query<ItemLookupRow>(
        `select i.item_id, c.timezone
           from checklist_items i
           join checklists c on c.checklist_id = i.checklist_id
          where i.item_id = $1 and i.user_id = $2`,
        [itemId, ctx.userId],
      );
      if (!item) {
        return { found: false, itemId, completed: false, occurrenceDate: null };
      }

      const occurrenceDate = localParts(new Date(), item.timezone).date;
      if (completed) {
        await ctx.db.query(
          `insert into checklist_item_completions (item_id, user_id, occurrence_date)
           values ($1, $2, $3::date)
           on conflict (item_id, occurrence_date) do update set completed_at = now()`,
          [itemId, ctx.userId, occurrenceDate],
        );
      } else {
        await ctx.db.query(
          `delete from checklist_item_completions
            where item_id = $1 and user_id = $2 and occurrence_date = $3::date`,
          [itemId, ctx.userId, occurrenceDate],
        );
      }
      return { found: true, itemId, completed, occurrenceDate };
    },
  };
}
