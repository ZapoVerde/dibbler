/**
 * @file plugins/lists/src/listMatch.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — which list a name refers to, given the rows the caller can see
 * @description
 * The decision half of list lookup, split from listLookup.ts's Postgres IO. That module used to
 * both settle which row a name meant and query for it — a blend of §8's Pure Function and IO
 * Wrapper categories, which §8 says is two modules. This is the pure one: rows in, one row or
 * undefined out, no session and no state.
 *
 * Lists are matched by name, case-insensitively: "grocery list" and "Grocery List" are the same
 * list, and the caller's own list wins a name collision so a command like "add milk to Grocery
 * List" never silently lands on someone else's list when the caller has one of their own. Among
 * several candidates in the winning group the oldest wins, which is the order the SQL used to
 * apply — keeping the choice here makes it testable without a database.
 *
 * @api-declaration
 * normaliseListName(name) — the case-insensitive identity two list names are compared by
 * belongsToCaller(row, userId) — whether this row is the caller's own list rather than a shared one
 * chooseListRow(rows, userId, wantedName) — the caller's own list first, then the oldest candidate
 * toFoundList(row) — the database row as the shape callers receive
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export interface FoundList {
  listId: string;
  name: string;
  ownerId: string;
  sharedWith: string[];
}

/** A `lists` row as the lookup queries select it. `created_at` only settles ties between
 *  candidates; it is not part of FoundList. */
export interface ListRow {
  list_id: string;
  name: string;
  user_id: string;
  shared_with: string[];
  created_at: string | Date;
}

export function normaliseListName(name: string): string {
  return name.toLowerCase();
}

export function belongsToCaller(row: ListRow, userId: string): boolean {
  return row.user_id === userId;
}

function createdAtTime(row: ListRow): number {
  const value = row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at);
  return Number.isNaN(value) ? 0 : value;
}

export function chooseListRow(
  rows: readonly ListRow[],
  userId: string,
  wantedName: string,
): ListRow | undefined {
  const wanted = normaliseListName(wantedName);
  const matching = rows.filter((row) => normaliseListName(row.name) === wanted);
  // The query already filters by name, so `matching` is normally all of `rows`; falling back to
  // `rows` keeps the choice identical if JS and the database ever disagree about case folding.
  const considered = matching.length > 0 ? matching : rows;
  const own = considered.filter((row) => belongsToCaller(row, userId));
  // A caller's own list wins outright; a shared list is only considered when they have none.
  const candidates = own.length > 0 ? own : considered;
  // Oldest first, as the previous `order by (user_id = $1) desc, created_at` did. The sort is
  // stable, so equal timestamps keep the query's order.
  return [...candidates].sort((a, b) => createdAtTime(a) - createdAtTime(b))[0];
}

export function toFoundList(row: ListRow): FoundList {
  return { listId: row.list_id, name: row.name, ownerId: row.user_id, sharedWith: row.shared_with };
}
