/**
 * @file plugins/lists/src/getShoppingListTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — resolves and reads the one dedicated Shopping list
 * @description
 * The read-side entry point for docs/shopping-list.md. It makes the dedicated list exist on first
 * use (adopting an existing "Shopping List"/"Grocery List" so the deployment keeps its history),
 * runs the same lazy retention sweep as get_list_items, and returns that one list's items —
 * pending by default, or pending + still-within-retention done items when include_done is true.
 *
 * The recipes-side shoppingListTarget.ts duplicates this small resolver for the write path; same
 * sibling-plugin convention as findOrCreateList in both plugins.
 *
 * @api-declaration
 * createGetShoppingListTool() — returns the get_shopping_list RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { DbSession } from '@dibbler/orchestrator/postgres';
import { archiveExpiredItems, readListItems } from './readListItems.js';

const DEFAULT_NAME = 'Shopping List';
const RETENTION_DAYS = 3;

async function ensureShoppingList(db: DbSession, userId: string): Promise<{ listId: string; name: string }> {
  const existing = await db.query<{ list_id: string; name: string }>(
    `select list_id, name from lists where user_id = $1 and is_shopping limit 1`,
    [userId],
  );
  if (existing[0]) return { listId: existing[0].list_id, name: existing[0].name };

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
    return { listId: adoptable[0].list_id, name: adoptable[0].name };
  }

  const inserted = await db.query<{ list_id: string; name: string }>(
    `insert into lists (user_id, name, is_shopping, done_retention_days) values ($1, $2, true, $3) returning list_id, name`,
    [userId, DEFAULT_NAME, RETENTION_DAYS],
  );
  return { listId: inserted[0]!.list_id, name: inserted[0]!.name };
}

export function createGetShoppingListTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_shopping_list',
      description:
        'Get the official Shopping list (creating it on first use, and adopting an existing Shopping or Grocery list rather than making a second one). This is the default home for shopping and grocery items. Returns pending items by default; include_done adds items ticked within the last three days.',
      parameters: {
        type: 'object',
        properties: {
          include_done: { type: 'boolean', description: 'Also include items ticked within the retention window (three days).' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const includeDone = typeof (args as { include_done?: unknown })?.include_done === 'boolean' ? (args as { include_done: boolean }).include_done : false;
      const list = await ensureShoppingList(ctx.db, ctx.userId);
      await archiveExpiredItems(ctx.db, ctx.userId);
      const items = await readListItems(ctx.db, ctx.userId, { listId: list.listId, includeDone });
      return { listId: list.listId, listName: list.name, items };
    },
  };
}
