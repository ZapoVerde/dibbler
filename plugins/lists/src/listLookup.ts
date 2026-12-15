/**
 * @file plugins/lists/src/listLookup.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — find-or-create queries for named lists
 * @description
 * Lists are looked up by name, case-insensitively, among the lists the caller can see — their own
 * first, then any shared with them. "grocery list" and "Grocery List" are the same list, and an
 * owner's own list wins a name collision so a command like "add milk to Grocery List" never
 * silently lands on someone else's list when the caller has one of their own. Both createListTool
 * and addListItemTool go through this so "add milk to my grocery list" works whether or not that
 * list already exists, without the model ever needing to call create_list first. tags only apply
 * when a list is newly created; find-or-create never overwrites an existing list's tags, so a
 * later call can't accidentally wipe them.
 *
 * This module is the IO half only: the queries and the insert. Which candidate row a name refers
 * to is a pure decision, and lives in listMatch.ts — the two used to be one file, which made it a
 * blend of Pure Function and IO Wrapper rather than one of §8's categories. Every export here
 * keeps the name and signature it had before that split, so callers did not change.
 *
 * A shared list is returned with its owner id: callers that must not create anything (delete_list,
 * update_list_settings) use findOwnedListByName instead, because only the owner may mutate the
 * list row itself.
 *
 * @api-declaration
 * findOrCreateList(db, userId, name, tags?) — returns the existing (own or shared) or newly-created list
 * findListByName(db, userId, name) — the read-only half, across own + shared lists
 * findOwnedListByName(db, userId, name) — the read-only half restricted to lists this user owns
 * findListById(db, userId, listId) — resolves a visible list by id (the frontend's precise path)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import { chooseListRow, toFoundList } from './listMatch.js';
import type { FoundList, ListRow } from './listMatch.js';

export type { FoundList } from './listMatch.js';

export async function findListByName(db: DbSession, userId: string, name: string): Promise<FoundList | undefined> {
  const candidates = await db.query<ListRow>(
    `select list_id, name, user_id, shared_with, created_at
       from lists
      where lower(name) = lower($2)
        and (user_id = $1 or $1 = any(shared_with))`,
    [userId, name],
  );
  const chosen = chooseListRow(candidates, userId, name);
  return chosen ? toFoundList(chosen) : undefined;
}

export async function findOwnedListByName(db: DbSession, userId: string, name: string): Promise<FoundList | undefined> {
  const existing = await db.query<ListRow>(
    `select list_id, name, user_id, shared_with, created_at
       from lists
      where user_id = $1 and lower(name) = lower($2)
      limit 1`,
    [userId, name],
  );
  return existing[0] ? toFoundList(existing[0]) : undefined;
}

export async function findOwnedListById(db: DbSession, userId: string, listId: string): Promise<FoundList | undefined> {
  const existing = await db.query<ListRow>(
    `select list_id, name, user_id, shared_with, created_at
       from lists
      where user_id = $1 and list_id = $2
      limit 1`,
    [userId, listId],
  );
  return existing[0] ? toFoundList(existing[0]) : undefined;
}

export async function findListById(db: DbSession, userId: string, listId: string): Promise<FoundList | undefined> {
  const existing = await db.query<ListRow>(
    `select list_id, name, user_id, shared_with, created_at
       from lists
      where list_id = $2
        and (user_id = $1 or $1 = any(shared_with))
      limit 1`,
    [userId, listId],
  );
  return existing[0] ? toFoundList(existing[0]) : undefined;
}

async function insertList(
  db: DbSession,
  userId: string,
  name: string,
  tags: string[],
): Promise<{ listId: string; created: boolean; ownerId: string; name: string }> {
  const inserted = await db.query<{ list_id: string }>(
    `insert into lists (user_id, name, tags) values ($1, $2, $3) returning list_id`,
    [userId, name, tags],
  );
  return { listId: inserted[0]!.list_id, created: true, ownerId: userId, name };
}

export async function findOrCreateList(
  db: DbSession,
  userId: string,
  name: string,
  tags: string[] = [],
): Promise<{ listId: string; created: boolean; ownerId: string; name: string }> {
  const existing = await findListByName(db, userId, name);
  if (existing) {
    return { listId: existing.listId, created: false, ownerId: existing.ownerId, name: existing.name };
  }
  return insertList(db, userId, name, tags);
}

/** The explicit "create a list" path: a shared list with the same name is visible but not the
 *  caller's to rename or delete, so it is deliberately not adopted. */
export async function findOrCreateOwnedList(
  db: DbSession,
  userId: string,
  name: string,
  tags: string[] = [],
): Promise<{ listId: string; created: boolean; ownerId: string; name: string }> {
  const existing = await findOwnedListByName(db, userId, name);
  if (existing) {
    return { listId: existing.listId, created: false, ownerId: existing.ownerId, name: existing.name };
  }
  return insertList(db, userId, name, tags);
}
