/**
 * @file plugins/lists/src/completeListItemTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — marks a list item done, by id or by name/product
 * @description
 * Only records that the item was completed (status + completed_at) — deliberately does not write
 * to shopping_logs or any other table, even for items on a list tagged "shopping". That linkage was
 * considered and explicitly rejected: maintaining real inventory/pantry state was judged not worth
 * the complexity until there's an actual use for it (see docs/spec.md).
 *
 * An item can be addressed by item_id (what the Shopping view sends, so a rendered line like
 * "2 bunches Kale" never has to be re-parsed) or by name. Name lookup is case-insensitive and also
 * matches the reconciled product's canonical name, so "check off kale" works even though the row's
 * display line is "1 bunch Kale". When list_name is omitted it searches across all lists and
 * completes the most recently created match.
 *
 * After a successful completion, best-effort syncs the change to Notion (notionSync.ts) in the
 * background — never awaited, so a slow or failing Notion API never adds latency to checking an
 * item off.
 *
 * @api-declaration
 * createCompleteListItemTool(notion, db) — returns the complete_list_item RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, best-effort background
 *                      Notion IO)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given, and independently via db for the
 *                      background Notion sync), Notion API]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { notifyListItemChanged } from '@dibbler/orchestrator/list-item-events';

interface CompleteListItemArgs {
  item_id?: string;
  item_name?: string;
  list_name?: string;
}

function isCompleteListItemArgs(value: unknown): value is CompleteListItemArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.item_id !== undefined && typeof v.item_id !== 'string') return false;
  if (v.item_name !== undefined && (typeof v.item_name !== 'string' || v.item_name === '')) return false;
  return Boolean(v.item_id) || typeof v.item_name === 'string';
}

export function createCompleteListItemTool(): RegisteredTool {
  return {
    definition: {
      name: 'complete_list_item',
      description:
        'Mark a list item as done (e.g. checking it off). Address it by item_id when you have one, or by name (matches the rendered line or the product name). If multiple pending items match, completes the most recently added one.',
      parameters: {
        type: 'object',
        properties: {
          item_id: { type: 'string', description: 'The exact item to complete, when its id is known.' },
          item_name: { type: 'string', description: 'The name to look for, when no id is known.' },
          list_name: { type: 'string', description: 'Optional: only look for the item on this list.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      // The Notion page belongs to the member who added the item, so the client is resolved after
      // the row is found (below) rather than for the caller up front.
      if (!isCompleteListItemArgs(args)) {
        throw new Error('complete_list_item requires an item_id or a non-empty item_name: string argument');
      }

      const rows = await ctx.db.query<{
        item_id: string;
        list_id: string;
        list_name: string;
        item_name: string;
        completed_at: string;
        added_by: string | null;
      }>(
        `update list_items li
         set status = 'done', completed_at = now()
         from lists l
         where li.list_id = l.list_id
           and li.item_id = (
             select li2.item_id
             from list_items li2
             join lists l2 on l2.list_id = li2.list_id
             where (l2.user_id = $1 or $1 = any(l2.shared_with))
               and li2.status = 'pending'
               and li2.archived_at is null
               and (
                 ($2::uuid is not null and li2.item_id = $2::uuid)
                 or (
                   $2::uuid is null
                   and (
                     lower(li2.item_name) = lower($3)
                     or exists (
                       select 1 from products p
                       where p.product_id = li2.product_id and lower(p.name) = lower($3)
                     )
                   )
                 )
               )
               and ($4::text is null or lower(l2.name) = lower($4))
             order by li2.created_at desc
             limit 1
           )
         returning li.item_id, li.list_id, l.name as list_name, li.item_name, li.completed_at, li.added_by`,
        [ctx.userId, args.item_id ?? null, args.item_name ?? null, args.list_name ?? null],
      );

      if (!rows[0]) {
        return { completed: false, reason: `no pending item named "${args.item_name ?? args.item_id}" was found` };
      }
      const item = rows[0];
      // A shared item's mirror belongs to the member who added it, not necessarily whoever ticked
      // it off — so the notification names the owner rather than the caller.
      notifyListItemChanged({
        kind: 'upserted',
        ownerUserId: item.added_by ?? ctx.userId,
        item: {
          itemId: item.item_id,
          itemName: item.item_name,
          listName: item.list_name,
          status: 'done',
          completedAt: item.completed_at,
        },
      });

      return { completed: true, itemId: item.item_id, listId: item.list_id, itemName: item.item_name };
    },
  };
}
