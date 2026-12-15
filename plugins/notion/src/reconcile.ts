/**
 * @file plugins/notion/src/reconcile.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — inbound half of the Notion Sync Gateway (docs/spec.md §6.4)
 * @description
 * Polling, not a webhook endpoint: Notion's own webhook system exists (confirmed live in the
 * connection's dashboard), but polling avoids exposing a new public inbound route on the
 * orchestrator (which accepts zero unauthenticated inbound traffic — see spec.md's Phase 5
 * network-perimeter notes) and avoids verifying webhook payload signatures for an install-scale
 * feature where a ~30s poll delay is imperceptible. Revisit if that latency ever actually matters.
 *
 * For every page currently in the Lists data source:
 *   - Known (in notion_sync_map, matched by notion_page_id): adopt ONLY its Done/Completed-At
 *     state into Postgres — never its Item/List (name) properties. Postgres stays authoritative
 *     for identity/naming; a rename in Notion is simply overwritten back by the next outbound
 *     push (client.ts). Checking something off in Notion is the explicit feature; silently
 *     renaming Dibbler's own data from an external edit is not.
 *   - Unmapped (no matching sync_map row): a page created directly in Notion, not yet tracked.
 *     Adopted as a brand-new list_items row (creating its list if needed), attributed to the
 *     client's owner, with a fresh notion_sync_map entry minted right then — this is the "add
 *     items directly in Notion" half of what was asked for. Pages with no title yet are skipped
 *     until a later poll sees a real name.
 *
 * Each page is reconciled in its own transaction rather than one for the whole batch, so one
 * page's failure does not roll back the rest. Caught live: outbound sync creates the Notion page
 * and THEN inserts notion_sync_map — a poll landing in that window sees the brand-new page as
 * "unmapped" and would adopt it a second time. `notion_sync_map.notion_page_id` has a unique
 * constraint (db/migrations/0005) that turns that race into a caught conflict instead of a silent
 * duplicate row.
 *
 * **This file used to live in `plugins/lists`.** It moved with the outbound half: Notion sync is a
 * capability built on Lists, not part of it, and this is the only remaining place the two ever met.
 * The writes it performs against `list_items` are the same ones it always did — it is a subscriber
 * plus a poll over core's data, which is what a plugin acting on core is for.
 *
 * @api-declaration
 * reconcileOnce(db, notion) — one poll pass; exported so verification can drive it deterministically
 * startNotionReconcileLoop(db, resolver, listUsersWithToken, intervalMs) — immediate pass, then every
 *   intervalMs; returns a stop function
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, Notion API IO, owns a timer)
 *     state_ownership: [the setInterval timer it starts]
 *     external_io:     [Postgres (via PostgresClient), Notion API (via NotionClient)]
 */

import { log } from '@dibbler/orchestrator/logger';
import type { DbSession, PostgresClient } from '@dibbler/orchestrator/postgres';
import type { NotionClient, NotionListItemPage } from './client.js';
import type { NotionResolver } from './resolver.js';
import { SOURCE_TABLE } from './sync.js';

/** The list a Notion-originated page lands in when its List property is empty. */
const DEFAULT_LIST_NAME = 'Notion Inbox';

interface FoundList {
  listId: string;
}

/**
 * Find-or-create a list by name for one member. Deliberately a local copy rather than an import
 * from `plugins/lists`: a plugin may act on core's *data*, not on a sibling's code
 * (docs/modularity.md §6, rule 2). The duplication is two statements and the only shared fact is
 * the column names.
 */
async function findOrCreateList(
  db: DbSession,
  userId: string,
  name: string,
): Promise<FoundList> {
  const existing = await db.query<{ list_id: string }>(
    `select list_id from lists where user_id = $1 and lower(name) = lower($2) limit 1`,
    [userId, name],
  );
  if (existing[0]) return { listId: existing[0].list_id };
  const inserted = await db.query<{ list_id: string }>(
    `insert into lists (user_id, name) values ($1, $2) returning list_id`,
    [userId, name],
  );
  return { listId: inserted[0]!.list_id };
}

async function reconcilePage(
  db: PostgresClient,
  notion: NotionClient,
  page: NotionListItemPage,
): Promise<void> {
  await db.withUserScope(notion.ownerUserId, async (session) => {
    const existing = await session.query<{ source_row_id: string }>(
      `select source_row_id from notion_sync_map where source_table = $1 and notion_page_id = $2`,
      [SOURCE_TABLE, page.pageId],
    );

    if (existing[0]) {
      const status = page.done ? 'done' : 'pending';
      const completedAt = page.done ? page.completedAt ?? new Date().toISOString() : null;
      await session.query(
        `update list_items set status = $2, completed_at = $3
         where item_id = $1 and status is distinct from $2`,
        [existing[0].source_row_id, status, completedAt],
      );
      return;
    }

    if (!page.itemName) return; // still being typed in Notion, no title yet

    // Inside this page's own transaction: the list and the item it holds must commit together, or
    // a rollback would leave an empty list behind.
    const { listId } = await findOrCreateList(
      session,
      notion.ownerUserId,
      page.listName || DEFAULT_LIST_NAME,
    );
    const status = page.done ? 'done' : 'pending';
    const completedAt = page.done ? page.completedAt ?? new Date().toISOString() : null;

    const inserted = await session.query<{ item_id: string }>(
      `insert into list_items (list_id, user_id, item_name, status, completed_at)
       values ($1, $2, $3, $4, $5) returning item_id`,
      [listId, notion.ownerUserId, page.itemName, status, completedAt],
    );

    // Can conflict on notion_page_id if the outbound direction created this same page and is
    // mid-way through writing its own sync_map row — see the module docstring. Throwing here rolls
    // back just this page's transaction (including the list_items insert above), and the caller
    // logs and moves on rather than aborting the whole poll.
    await session.query(
      `insert into notion_sync_map (user_id, source_table, source_row_id, notion_database_id, notion_page_id, last_synced_at)
       values ($1, $2, $3, $4, $5, now())`,
      [notion.ownerUserId, SOURCE_TABLE, inserted[0]!.item_id, notion.listsDataSourceId, page.pageId],
    );
    log.info(`adopted a new list item created directly in Notion: "${page.itemName}"`);
  });
}

export async function reconcileOnce(db: PostgresClient, notion: NotionClient): Promise<void> {
  const pages = await notion.queryListItemsDataSource();

  for (const page of pages) {
    try {
      await reconcilePage(db, notion, page);
    } catch (err) {
      log.error(`failed to reconcile Notion page ${page.pageId} (skipped, will retry next poll)`, err);
    }
  }
}

/**
 * The poll. Started in `startBackgroundJobs`, never in `registerTools`: a disabled package is still
 * imported for its `info`, so a reconciler started during registration would keep polling Notion
 * for a package the admin turned off.
 *
 * `listUsersWithToken` is the `user_credentials.listUsersWith` call, passed in rather than taken
 * from a deps bag so this module has exactly one dependency on core's storage beyond Postgres.
 */
export function startNotionReconcileLoop(
  db: PostgresClient,
  resolver: NotionResolver,
  listUsersWithToken: () => Promise<string[]>,
  intervalMs: number,
): () => void {
  async function tick(): Promise<void> {
    // Every member with their own Notion token, each against their own data source. A member who
    // has not connected is simply skipped; nobody's workspace is read on someone else's behalf.
    const users = await listUsersWithToken();
    for (const userId of users) {
      const notion = await resolver.notion(userId);
      if (!notion) continue;
      try {
        await reconcileOnce(db, notion);
      } catch (err) {
        log.error(`Notion reconciliation failed for ${userId} (will retry next interval)`, err);
      }
    }
  }

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
