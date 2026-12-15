/**
 * @file plugins/lists/src/getListsTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — reads back the lists themselves, not their items
 * @description
 * Everything else in this plugin surfaces lists only indirectly, by distinct-ing list_name off of
 * get_list_items's rows — which means a list with zero items is invisible to any caller. That gap
 * didn't matter until per-list display settings (show_priority/show_due_dates,
 * db/migrations/0041_list_display_flags.sql) needed somewhere to live for a list the frontend
 * hasn't fetched any items for yet, e.g. a just-created empty list. This tool is the fix: a direct
 * read of the `lists` rows themselves.
 *
 * Since db/migrations/0102_list_sharing.sql it also carries the sharing facts — owner, the member
 * ids the list is shared with, and those members' display names — because the Lists view needs
 * them to decide whether to offer the share control and whose list it is looking at. Names are
 * projected from `users`; emails never are. The visible set is owned lists plus lists shared with
 * the caller, matching the table's own SELECT policy (this query filters explicitly so a future
 * policy change doesn't silently widen the tool's result).
 *
 * @api-declaration
 * createGetListsTool() — returns the get_lists RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface ListRow {
  list_id: string;
  name: string;
  tags: string[];
  show_priority: boolean;
  show_due_dates: boolean;
  owner_id: string;
  owner_name: string;
  shared_with: string[];
  shared_with_names: string[];
}

export function createGetListsTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_lists',
      description:
        "Get the lists visible to the user (their own plus any shared with them), with owner, sharing and display settings — not their items. Use get_list_items for items.",
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    handler: async (_args, ctx) => {
      const rows = await ctx.db.query<ListRow>(
        `select l.list_id, l.name, l.tags, l.show_priority, l.show_due_dates,
                l.user_id as owner_id, owner.name as owner_name,
                l.shared_with,
                coalesce(
                  (select array_agg(m.name order by lower(m.name), m.name)
                     from users m
                    where m.user_id = any(l.shared_with)),
                  '{}'::text[]
                ) as shared_with_names
           from lists l
           join users owner on owner.user_id = l.user_id
          where l.user_id = $1 or $1 = any(l.shared_with)
          order by lower(l.name), l.user_id`,
        [ctx.userId],
      );

      return rows.map((r) => ({
        listId: r.list_id,
        name: r.name,
        tags: r.tags,
        showPriority: r.show_priority,
        showDueDates: r.show_due_dates,
        ownerId: r.owner_id,
        ownerName: r.owner_name,
        sharedWith: r.shared_with,
        sharedWithNames: r.shared_with_names,
        isOwner: r.owner_id === ctx.userId,
      }));
    },
  };
}
