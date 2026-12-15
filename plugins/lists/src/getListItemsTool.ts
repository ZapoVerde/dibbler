/**
 * @file plugins/lists/src/getListItemsTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — reads list items back through the shared read path
 * @description
 * Defaults to pending items only (the common "what do I still need to get" ask) across all lists
 * visible to the caller — their own plus any shared with them. Pass list_id (the frontend's
 * precise path, so two same-named lists never merge) or list_name (the chat path) to scope to one
 * list, or include_done to also see recently completed items. Read-only from the caller's point of
 * view, but the shared read path first runs the lazy retention sweep (readListItems.ts) — so
 * "include_done" is a bounded window rather than an ever-growing history, and archived rows never
 * appear.
 *
 * Reconciled rows carry product_id/amount/unit/amount_base/estimated/raw_line alongside the
 * rendered item_name; the Shopping view uses those for the "~" and the provenance parenthetical.
 * Legacy rows simply have them null, so this tool's shape stays usable for both. Every row also
 * carries its list id/owner and the members who added/ticked it (0102_list_sharing.sql), so chat
 * can name the person behind a shared-line action instead of describing it as anonymous.
 *
 * Sorted by each item's own list's section_order when defined (a grocery store walk order), falling
 * back to created_at — same behaviour as before, now shared with get_shopping_list.
 *
 * @api-declaration
 * createGetListItemsTool() — returns the get_list_items RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { archiveExpiredItems, readListItems } from './readListItems.js';

function isGetListItemsArgs(value: unknown): value is { list_id?: string; list_name?: string; include_done?: boolean } {
  return typeof value === 'object' && value !== null;
}

export function createGetListItemsTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_list_items',
      description:
        "Get items across the lists visible to the user (their own plus lists shared with them). Defaults to pending (not-yet-done) items; optionally scope to one list by id or name, or include recently-completed items.",
      parameters: {
        type: 'object',
        properties: {
          list_id: { type: 'string', description: 'Optional: only return items from this exact list id (from get_lists).' },
          list_name: { type: 'string', description: 'Optional: only return items from this list name.' },
          include_done: { type: 'boolean', description: "Optional: also include items completed within this list's retention window (three days on the Shopping list)." },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetListItemsArgs(args)) {
        throw new Error('get_list_items requires an object argument');
      }

      await archiveExpiredItems(ctx.db, ctx.userId);
      return readListItems(ctx.db, ctx.userId, {
        listId: args.list_id ?? null,
        listName: args.list_name ?? null,
        includeDone: args.include_done ?? false,
      });
    },
  };
}
