/**
 * @file plugins/recipes/src/clearShoppingForEntry.ts
 * @stamp 2026-11-18
 * @architectural-role IO Wrapper — takes one plan entry off the shopping list
 * @description
 * The rule the meal plan follows is "whatever happens to a planned meal happens to the shopping it
 * produced". That is three actions, all of which must agree: removing a meal, clearing a day, and
 * moving a meal onto a slot that was already taken (where replacing the occupant is the removal).
 * So the sequence lives here once rather than three times.
 *
 * A generated shopping row records the plan entries it exists for two ways:
 *
 *   needed_for_entry_ids  uuid[]  — identity. Two planned helpings of the same recipe differ here.
 *   needed_for            text[]  — the meal names a person reads, kept in step with the ids.
 *
 * Rows written before db/migrations/0148 have labels only, so they are matched on the label as a
 * fallback. That is ambiguous exactly in the duplicate-recipe case the ids exist to fix, which is
 * the honest best that old data allows; nothing is guessed.
 *
 * A row that no remaining entry needs is deleted — unless the caller's RLS refuses (they are on a
 * shared list but did not add the row), in which case the entry is stripped from it so it cannot
 * claim a plan entry that no longer exists. A ticked row is never touched: it is a record of what
 * was bought, not a plan.
 *
 * @api-declaration
 * clearShoppingForEntry(db, userId, { planEntryId, mealName }) →
 *   { removed: string[], kept: string[] } — the row names, for the caller's report
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres, list-item change notifications]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import { notifyListItemChanged } from '@dibbler/orchestrator/list-item-events';

interface EntryRef {
  planEntryId: string;
  /** The recipe name, used only as the legacy fallback for rows written before entry ids existed. */
  mealName: string;
}

interface ShoppingRow {
  item_id: string;
  needed_for: string[];
  needed_for_entry_ids: string[];
  item_name: string;
  added_by: string | null;
}

export async function clearShoppingForEntry(
  db: DbSession,
  userId: string,
  entry: EntryRef,
): Promise<{ removed: string[]; kept: string[] }> {
  // Only rows a person has not ticked off are a plan; a done row is a record of what was bought.
  const affected = await db.query<ShoppingRow>(
    `select li.item_id, li.needed_for, li.needed_for_entry_ids, li.item_name, li.added_by
       from list_items li
       join lists l on l.list_id = li.list_id
      where (l.user_id = $1 or $1 = any(l.shared_with))
        and li.status = 'pending' and li.archived_at is null
        and (
          $2 = any(li.needed_for_entry_ids)
          or (cardinality(li.needed_for_entry_ids) = 0 and $3 = any(li.needed_for))
        )`,
    [userId, entry.planEntryId, entry.mealName],
  );

  const removed: string[] = [];
  const kept: string[] = [];

  for (const row of affected) {
    const remainingIds = row.needed_for_entry_ids.filter((id) => id !== entry.planEntryId);
    // Legacy rows carry no ids at all; there is nothing to drop an id from, so the label decides.
    const legacy = row.needed_for_entry_ids.length === 0;
    const remainingLabels = legacy
      ? row.needed_for.filter((meal) => meal !== entry.mealName)
      : await labelsForEntries(db, userId, remainingIds);

    if (remainingIds.length === 0 && remainingLabels.length === 0) {
      const deleted = await db.query<{ item_id: string }>(
        `delete from list_items where item_id = $1 returning item_id`,
        [row.item_id],
      );
      if (deleted[0]) {
        notifyListItemChanged({ kind: 'removed', ownerUserId: row.added_by ?? userId, itemId: row.item_id });
        removed.push(row.item_name);
        continue;
      }
      // Refused by RLS: strip the entry rather than leave a row pointing at a plan entry that is
      // gone. It stays on the list as a plain item, which is what the deployment can actually act on.
      await db.query(
        `update list_items set needed_for = '{}', needed_for_entry_ids = '{}' where item_id = $1`,
        [row.item_id],
      );
      kept.push(row.item_name);
      continue;
    }

    await db.query(
      `update list_items set needed_for = $2, needed_for_entry_ids = $3 where item_id = $1`,
      [row.item_id, remainingLabels, remainingIds],
    );
    kept.push(row.item_name);
  }

  return { removed, kept };
}

/** The meal names behind a set of plan entries, in the order the ids are given. Empty ids means
 *  the caller no longer needs any labels, so no query is issued. */
async function labelsForEntries(db: DbSession, userId: string, planEntryIds: string[]): Promise<string[]> {
  if (planEntryIds.length === 0) return [];
  const rows = await db.query<{ plan_entry_id: string; meal_name: string }>(
    `select mpe.plan_entry_id, rm.meal_name
       from meal_plan_entries mpe
       join recipes_meals rm on rm.recipe_id = mpe.recipe_id
      where mpe.user_id = $1 and mpe.plan_entry_id = any($2::uuid[])`,
    [userId, planEntryIds],
  );
  const byId = new Map(rows.map((row) => [row.plan_entry_id, row.meal_name]));
  return planEntryIds.map((id) => byId.get(id)).filter((name): name is string => name !== undefined);
}
