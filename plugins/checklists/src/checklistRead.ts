/**
 * @file plugins/checklists/src/checklistRead.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the shared checklist read path
 * @description
 * One read serves both the daily-brief widget (activeOnly) and the management view (all). It
 * loads the checklist rows, their ordered items, and the completions for each checklist's own
 * local occurrence date, then derives activeNow with checklistSchedule.ts. Completion rows are
 * keyed by occurrence date, so yesterday's ticks never leak into today's read even if the row is
 * still in the table.
 *
 * @api-declaration
 * readChecklists(db, userId, opts) — checklists with items, activeNow, and per-occurrence done
 * readChecklist(db, userId, checklistId) — one checklist or null
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { ChecklistItemRecord, ChecklistRecord } from './checklistTypes.js';
import { formatClock } from './checklistTypes.js';
import { isActiveNow, localParts } from './checklistSchedule.js';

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
  checklist_id: string;
  label: string;
  position: number;
}

interface CompletionRow {
  item_id: string;
  occurrence_date: string;
}

export async function readChecklists(
  db: DbSession,
  userId: string,
  opts: { activeOnly?: boolean; now?: Date } = {},
): Promise<ChecklistRecord[]> {
  const now = opts.now ?? new Date();
  const rows = await db.query<ChecklistRow>(
    `select checklist_id, title, days_of_week, start_minute, end_minute, timezone, active
       from checklists
      where user_id = $1
        and ($2::boolean is not true or active)
      order by title, created_at`,
    [userId, opts.activeOnly ?? false],
  );
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.checklist_id);
  const itemRows = await db.query<ItemRow>(
    `select item_id, checklist_id, label, position
       from checklist_items
      where user_id = $1
        and checklist_id = any($2::uuid[])
      order by checklist_id, position, created_at`,
    [userId, ids],
  );

  const localByChecklist = new Map<string, { date: string; activeNow: boolean }>();
  for (const row of rows) {
    const local = localParts(now, row.timezone);
    localByChecklist.set(row.checklist_id, {
      date: local.date,
      activeNow: isActiveNow(row.days_of_week, row.start_minute, row.end_minute, now, row.timezone),
    });
  }

  const dates = [...new Set([...localByChecklist.values()].map((local) => local.date))];
  const completions = dates.length
    ? await db.query<CompletionRow>(
        `select item_id, occurrence_date::text as occurrence_date
           from checklist_item_completions
          where user_id = $1
            and occurrence_date = any($2::date[])`,
        [userId, dates],
      )
    : [];
  const doneKeys = new Set(completions.map((row) => `${row.item_id}|${row.occurrence_date}`));

  const itemsByChecklist = new Map<string, ChecklistItemRecord[]>();
  for (const row of itemRows) {
    const occurrence = localByChecklist.get(row.checklist_id)?.date ?? '';
    const list = itemsByChecklist.get(row.checklist_id) ?? [];
    list.push({
      itemId: row.item_id,
      label: row.label,
      position: row.position,
      done: doneKeys.has(`${row.item_id}|${occurrence}`),
    });
    itemsByChecklist.set(row.checklist_id, list);
  }

  const result = rows.map<ChecklistRecord>((row) => {
    const local = localByChecklist.get(row.checklist_id)!;
    return {
      checklistId: row.checklist_id,
      title: row.title,
      daysOfWeek: row.days_of_week,
      startTime: formatClock(row.start_minute),
      endTime: formatClock(row.end_minute),
      timezone: row.timezone,
      active: row.active,
      activeNow: local.activeNow,
      occurrenceDate: local.date,
      items: itemsByChecklist.get(row.checklist_id) ?? [],
    };
  });

  return opts.activeOnly ? result.filter((checklist) => checklist.activeNow) : result;
}

export async function readChecklist(
  db: DbSession,
  userId: string,
  checklistId: string,
  now: Date = new Date(),
): Promise<ChecklistRecord | null> {
  const rows = await readChecklists(db, userId, { now });
  return rows.find((checklist) => checklist.checklistId === checklistId) ?? null;
}
