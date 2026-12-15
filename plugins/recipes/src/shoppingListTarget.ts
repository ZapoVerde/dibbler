/**
 * @file plugins/recipes/src/shoppingListTarget.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — resolves the workspace's one dedicated Shopping list
 * @description
 * docs/shopping-list.md: the shopping list is a normal `lists` row carrying is_shopping and a
 * three-day done-retention. This module is the write-side resolver used by meal-plan generation.
 *
 * It adopts an existing "Shopping List" or "Grocery List" rather than creating a second list, so a
 * household that has been using the old default keeps its history and simply gains the dedicated
 * flag. Only when neither exists does it insert one. The read side (plugins/lists'
 * getShoppingListTool.ts) deliberately duplicates this small resolver, same sibling-plugin
 * convention as findOrCreateList.
 *
 * @api-declaration
 * findOrCreateShoppingList(db, userId) — {listId, name, created}; created is true only when a new
 *   row was inserted, so the caller can avoid claiming it adopted something
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';

const DEFAULT_NAME = 'Shopping List';
const RETENTION_DAYS = 3;

export async function findOrCreateShoppingList(
  db: DbSession,
  userId: string,
): Promise<{ listId: string; name: string; created: boolean }> {
  const existing = await db.query<{ list_id: string; name: string }>(
    `select list_id, name from lists where user_id = $1 and is_shopping limit 1`,
    [userId],
  );
  if (existing[0]) return { listId: existing[0].list_id, name: existing[0].name, created: false };

  const adoptable = await db.query<{ list_id: string; name: string }>(
    `select list_id, name from lists
      where user_id = $1 and lower(name) in ('shopping list', 'grocery list')
      order by created_at limit 1`,
    [userId],
  );
  if (adoptable[0]) {
    await db.query(`update lists set is_shopping = true, done_retention_days = $1 where list_id = $2`, [
      RETENTION_DAYS,
      adoptable[0].list_id,
    ]);
    return { listId: adoptable[0].list_id, name: adoptable[0].name, created: false };
  }

  const inserted = await db.query<{ list_id: string; name: string }>(
    `insert into lists (user_id, name, is_shopping, done_retention_days) values ($1, $2, true, $3) returning list_id, name`,
    [userId, DEFAULT_NAME, RETENTION_DAYS],
  );
  return { listId: inserted[0]!.list_id, name: inserted[0]!.name, created: true };
}
