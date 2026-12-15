/**
 * @file plugins/lists/src/readListItems.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the shared read path for list and shopping-list items
 * @description
 * Both get_list_items and get_shopping_list need the same three things: lazily archive done rows
 * that are past their list's done_retention_days, read the non-archived rows (with the reconciled
 * product/amount columns), and sort by the list's own section_order. Keeping that in one module
 * stops the two tools drifting on the retention window — the exact thing docs/shopping-list.md
 * says "show ticked" should mean.
 *
 * Since db/migrations/0102_list_sharing.sql the visible set is owned lists plus lists shared with
 * the caller, and each row carries the list's id/owner and the members who added and ticked it.
 * list_id is returned alongside list_name so the frontend can select one of two same-named lists
 * precisely; chat callers get the owner's name too, so "who ticked the milk?" is answerable from
 * the tool result rather than guessed.
 *
 * The sweep is a write on the read path on purpose: there is no scheduler in a plugin, and a
 * three-day retention only needs to be true whenever someone looks, not to fire at a wall-clock
 * instant. It is idempotent (archived_at is null guards the update) and scoped to every list the
 * caller can see, so a shared list's done rows do not wait for the owner to open the app.
 *
 * @api-declaration
 * archiveExpiredItems(db, userId) — marks done rows older than their list's retention archived
 * readListItems(db, userId, opts) — non-archived items, optionally scoped to one list (by id or
 *   name) or to the dedicated shopping list, sorted by section_order then created_at
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';

export interface ListItemRecord {
  itemId: string;
  listId: string;
  listName: string;
  listOwnerId: string;
  listOwnerName: string;
  section: string | null;
  itemName: string;
  status: string;
  priority: string | null;
  dueAt: string | null;
  createdAt: string;
  completedAt: string | null;
  addedBy: string | null;
  addedByName: string | null;
  completedBy: string | null;
  completedByName: string | null;
  productId: string | null;
  amount: number | null;
  unit: string | null;
  amountBase: number | null;
  estimated: boolean;
  rawLine: string | null;
  /** The planned meals a generated shopping row exists for; empty for items a person added. */
  neededFor: string[];
}

interface ItemRow {
  item_id: string;
  list_id: string;
  list_name: string;
  list_owner_id: string;
  list_owner_name: string;
  section_order: string[];
  section: string | null;
  item_name: string;
  status: string;
  priority: string | null;
  due_at: string | null;
  created_at: string;
  completed_at: string | null;
  added_by: string | null;
  added_by_name: string | null;
  completed_by: string | null;
  completed_by_name: string | null;
  product_id: string | null;
  amount: string | number | null;
  unit: string | null;
  amount_base: string | number | null;
  estimated: boolean;
  raw_line: string | null;
  needed_for: string[];
}

function toNumber(value: string | number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' ? value : Number(value);
}

export async function archiveExpiredItems(db: DbSession, userId: string): Promise<void> {
  await db.query(
    `update list_items li
        set archived_at = now()
       from lists l
      where li.list_id = l.list_id
        and (l.user_id = $1 or $1 = any(l.shared_with))
        and li.status = 'done'
        and li.archived_at is null
        and li.completed_at is not null
        and l.done_retention_days is not null
        and li.completed_at < now() - make_interval(days => l.done_retention_days)`,
    [userId],
  );
}

export async function readListItems(
  db: DbSession,
  userId: string,
  opts: { listId?: string | null; listName?: string | null; includeDone: boolean; onlyShopping?: boolean },
): Promise<ListItemRecord[]> {
  const rows = await db.query<ItemRow>(
    `select li.item_id, li.list_id, l.name as list_name,
            l.user_id as list_owner_id, owner.name as list_owner_name,
            l.section_order, li.section, li.item_name, li.status,
            li.priority, li.due_at, li.created_at, li.completed_at,
            li.added_by, adder.name as added_by_name,
            li.completed_by, completer.name as completed_by_name,
            li.product_id, li.amount, li.unit, li.amount_base, li.estimated, li.raw_line, li.needed_for
       from list_items li
       join lists l on l.list_id = li.list_id
       join users owner on owner.user_id = l.user_id
       left join users adder on adder.user_id = li.added_by
       left join users completer on completer.user_id = li.completed_by
      where (l.user_id = $1 or $1 = any(l.shared_with))
        and li.archived_at is null
        and ($2::uuid is null or li.list_id = $2::uuid)
        and ($3::text is null or lower(l.name) = lower($3))
        and ($4 or li.status = 'pending')
        and ($5::boolean is not true or l.is_shopping)
      order by l.name, li.list_id, li.created_at`,
    [userId, opts.listId ?? null, opts.listName ?? null, opts.includeDone, opts.onlyShopping ?? false],
  );

  rows.sort((a, b) => {
    if (a.list_name !== b.list_name) return a.list_name.localeCompare(b.list_name);
    if (a.list_id !== b.list_id) return a.list_id.localeCompare(b.list_id);
    const rank = (row: ItemRow) => {
      if (!row.section) return Infinity;
      const index = row.section_order.indexOf(row.section);
      return index === -1 ? Infinity : index;
    };
    const rankDiff = rank(a) - rank(b);
    return rankDiff !== 0 ? rankDiff : Date.parse(a.created_at) - Date.parse(b.created_at);
  });

  return rows.map((row) => ({
    itemId: row.item_id,
    listId: row.list_id,
    listName: row.list_name,
    listOwnerId: row.list_owner_id,
    listOwnerName: row.list_owner_name,
    section: row.section,
    itemName: row.item_name,
    status: row.status,
    priority: row.priority,
    dueAt: row.due_at,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    addedBy: row.added_by,
    addedByName: row.added_by_name,
    completedBy: row.completed_by,
    completedByName: row.completed_by_name,
    productId: row.product_id,
    amount: toNumber(row.amount),
    unit: row.unit,
    amountBase: toNumber(row.amount_base),
    estimated: row.estimated,
    rawLine: row.raw_line,
    neededFor: row.needed_for ?? [],
  }));
}
