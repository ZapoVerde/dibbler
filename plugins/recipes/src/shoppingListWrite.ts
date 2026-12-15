/**
 * @file plugins/recipes/src/shoppingListWrite.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — resolving the list a generation run writes into
 * @description
 * One IO chore pulled out of shoppingListFromMealPlanTool.ts: resolving an explicitly named list
 * (the optional list_name override), which is find-or-create by name for one member.
 *
 * The Notion mirror that used to live here is gone. It was a duplicate of the mirror in
 * `plugins/lists`, copied because plugins had no shared channel; now there is one — core's
 * @dibbler/orchestrator/list-item-events — and neither package duplicates or imports the other.
 *
 * @api-declaration
 * findOrCreateNamedList(db, userId, name) — list_id for an explicitly named list
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';

export async function findOrCreateNamedList(db: DbSession, userId: string, name: string): Promise<string> {
  const existing = await db.query<{ list_id: string }>(
    `select list_id from lists where user_id = $1 and lower(name) = lower($2) limit 1`,
    [userId, name],
  );
  if (existing[0]) return existing[0].list_id;
  const inserted = await db.query<{ list_id: string }>(`insert into lists (user_id, name) values ($1, $2) returning list_id`, [
    userId,
    name,
  ]);
  return inserted[0]!.list_id;
}
