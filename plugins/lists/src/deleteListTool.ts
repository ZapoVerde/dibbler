/**
 * @file plugins/lists/src/deleteListTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — deletes a whole list and everything on it
 * @description
 * list_items.list_id has no cascade (db/migrations/0004_lists.sql), so deleting a list with items
 * still on it would otherwise fail at the DB level with an FK violation. This tool deletes the
 * items first — then the list row itself, all within this one handler call (already one
 * transaction via withUserScope). Each item's Notion cleanup (same as delete_list_item) fires in
 * the background, not awaited — deleting a list with many Notion-synced items would otherwise
 * block the response for one Notion round trip per item; notion_sync_map has no FK to list_items
 * (db/migrations/0002_schema.sql), so cleaning it up after the list's rows are already gone is
 * safe.
 *
 * Owner-only, and resolved through findOwnedListByName/findOwnedListById: a list shared with the
 * caller is visible but deleting it is not their call. Since collaboration means the owner's list
 * can hold items added by other members, each item's cleanup resolves the adder's own Notion
 * client instead of assuming the owner's.
 *
 * Addressed by list_id (the frontend's precise path) or list_name (the chat path); list_id wins
 * when both are present.
 *
 * @api-declaration
 * createDeleteListTool(notion, db) — returns the delete_list RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session; best-effort background
 *                      Notion API IO when notion is configured)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given, and independently via db for the
 *                      list-item change notification)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { findOwnedListById, findOwnedListByName } from './listLookup.js';
import { notifyListItemChanged } from '@dibbler/orchestrator/list-item-events';

function isDeleteListArgs(value: unknown): value is { list_id?: string; list_name?: string } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.list_id !== undefined && (typeof v.list_id !== 'string' || v.list_id === '')) return false;
  if (v.list_name !== undefined && (typeof v.list_name !== 'string' || v.list_name === '')) return false;
  return Boolean(v.list_id) || Boolean(v.list_name);
}

export function createDeleteListTool(): RegisteredTool {
  return {
    definition: {
      name: 'delete_list',
      description: 'Delete an entire list and all of its items, by id or name. Only the list owner can do this.',
      parameters: {
        type: 'object',
        properties: {
          list_id: { type: 'string', description: 'The exact list to delete, when its id is known.' },
          list_name: { type: 'string', description: 'The list to delete, by name. Ignored when list_id is given.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDeleteListArgs(args)) {
        throw new Error('delete_list requires a list_id or list_name: string argument');
      }

      const list = args.list_id
        ? await findOwnedListById(ctx.db, ctx.userId, args.list_id)
        : await findOwnedListByName(ctx.db, ctx.userId, args.list_name!);
      if (!list) {
        return {
          deleted: false,
          reason: args.list_id
            ? 'no list with that id is owned by the caller'
            : `no list named "${args.list_name}" is owned by the caller`,
        };
      }

      const items = await ctx.db.query<{ item_id: string; added_by: string | null }>(
        'select item_id, added_by from list_items where list_id = $1',
        [list.listId],
      );
      // Notified before the rows go, because the notification is what a mirror uses to archive its
      // copy — and it names each item's adder, whose account holds that copy.
      for (const item of items) {
        notifyListItemChanged({
          kind: 'removed',
          ownerUserId: item.added_by ?? ctx.userId,
          itemId: item.item_id,
        });
      }

      await ctx.db.query('delete from list_items where list_id = $1', [list.listId]);
      const [row] = await ctx.db.query<{ list_id: string; name: string }>(
        'delete from lists where list_id = $1 and user_id = $2 returning list_id, name',
        [list.listId, ctx.userId],
      );

      // A concurrent unshare/delete can make the final row vanish after the item delete; report
      // honestly rather than crashing on row!. The items are already gone at that point.
      if (!row) {
        return { deleted: false, reason: `list "${list.name}" disappeared while it was being deleted` };
      }
      return { deleted: true, listId: row.list_id, name: row.name, itemsDeleted: items.length };
    },
  };
}
