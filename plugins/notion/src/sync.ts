/**
 * @file plugins/notion/src/sync.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — the mint-and-stamp bridge between list_items and Notion
 * @description
 * docs/spec.md §6.4's identity mechanism: the only place a `list_items` row is linked to a Notion
 * page is `notion_sync_map`, keyed by `(source_table='list_items', source_row_id)`. First sync
 * creates the Notion page and mints that mapping row; every later sync looks the mapping up and
 * updates the existing page — never trusting Notion's own page content to say which row it is.
 *
 * **This file used to live in `plugins/lists`.** It moved because Notion sync is a capability built
 * *on* Lists, not part of it: Lists is core (four core tables hold foreign keys into `list_items`,
 * recipes writes it, the shopping list is a core surface), and a mirror of it may be an add-on. The
 * direction that made the move possible is core's `listItemEvents` registry — Lists announces a
 * change, this package subscribes, and neither imports the other.
 *
 * Deliberately best-effort: the Postgres write has already succeeded when a handler runs, so a
 * Notion or network failure is logged and never reaches the tool call. Postgres is already correct
 * regardless — per spec.md, Notion always loses on divergence, so a missed sync is stale until the
 * next edit, not a data problem. A no-op when there is no client (not connected).
 *
 * Also a no-op when the change's owner is not the client's owner: one Notion workspace belongs to
 * one owning Dibbler user. Caught live once — a test account's writes were pushing into the real
 * owner's workspace because that check did not exist.
 *
 * **Background, not awaited.** The caller's `DbSession` is released as soon as the tool handler
 * returns, which is before this finishes, so each entry point opens its own `withUserScope`
 * transaction against the top-level client. That is why the subscriber signature takes a
 * `PostgresClient` rather than a session.
 *
 * @api-declaration
 * syncListItemToNotion(session, notion, userId, item) — one upsert; never throws
 * cleanupListItemNotionPage(session, notion, userId, itemId) — archive the mirror and drop the map row
 * notionListItemHandler(deps) — the `ListItemChange` subscriber this package registers
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, Notion API IO)
 *     state_ownership: []
 *     external_io:     [Postgres, Notion API]
 */

import { log } from '@dibbler/orchestrator/logger';
import type { DbSession, PostgresClient } from '@dibbler/orchestrator/postgres';
import type { ListItemChange } from '@dibbler/orchestrator/list-item-events';
import type { NotionClient } from './client.js';
import type { NotionResolver } from './resolver.js';

/** Shared with reconcile.ts (the inbound direction) so both directions agree on the
 *  `notion_sync_map.source_table` value for this row family. */
export const SOURCE_TABLE = 'list_items';

export interface SyncableListItem {
  itemId: string;
  itemName: string;
  listName: string;
  status: string;
  completedAt: string | null;
}

export async function syncListItemToNotion(
  db: DbSession,
  notion: NotionClient | undefined,
  userId: string,
  item: SyncableListItem,
): Promise<void> {
  if (!notion || userId !== notion.ownerUserId) return;

  try {
    const existing = await db.query<{ notion_page_id: string }>(
      `select notion_page_id from notion_sync_map where source_table = $1 and source_row_id = $2`,
      [SOURCE_TABLE, item.itemId],
    );

    const { pageId } = await notion.upsertListItemPage({
      pageId: existing[0]?.notion_page_id,
      itemName: item.itemName,
      listName: item.listName,
      done: item.status === 'done',
      completedAt: item.completedAt,
    });

    if (existing[0]) {
      await db.query(
        `update notion_sync_map set last_synced_at = now() where source_table = $1 and source_row_id = $2`,
        [SOURCE_TABLE, item.itemId],
      );
    } else {
      await db.query(
        `insert into notion_sync_map (user_id, source_table, source_row_id, notion_database_id, notion_page_id, last_synced_at)
         values ($1, $2, $3, $4, $5, now())`,
        [userId, SOURCE_TABLE, item.itemId, notion.listsDataSourceId, pageId],
      );
    }
  } catch (err) {
    log.error(`Notion sync failed for list_items row ${item.itemId} (Postgres write already succeeded, unaffected)`, err);
  }
}

export async function cleanupListItemNotionPage(
  db: DbSession,
  notion: NotionClient | undefined,
  userId: string,
  itemId: string,
): Promise<void> {
  if (!notion || userId !== notion.ownerUserId) return;

  try {
    const existing = await db.query<{ notion_page_id: string }>(
      `select notion_page_id from notion_sync_map where source_table = $1 and source_row_id = $2`,
      [SOURCE_TABLE, itemId],
    );
    if (!existing[0]) return;

    await notion.archivePage(existing[0].notion_page_id);
    await db.query(`delete from notion_sync_map where source_table = $1 and source_row_id = $2`, [SOURCE_TABLE, itemId]);
  } catch (err) {
    log.error(`Notion cleanup failed for list_items row ${itemId} (Postgres delete proceeds regardless)`, err);
  }
}

/**
 * The subscriber. One handler for the whole package, registered once at load — not one per tool,
 * which would multiply every external call by the number of tools that write a list item.
 *
 * Each change opens its own transaction, because the write that notified us has already committed
 * and its session is back in the pool. A rejection is swallowed: `notifyListItemChanged` catches a
 * synchronous throw, but an async handler's rejection lands here, and an unhandled rejection must
 * never come from a background mirror.
 */
export function notionListItemHandler(
  db: PostgresClient,
  resolver: NotionResolver,
): (change: ListItemChange) => void {
  const run = (change: ListItemChange): void => {
    void (async () => {
      const notion = await resolver.notion(change.ownerUserId);
      if (!notion) return;
      if (change.kind === 'removed') {
        await db.withUserScope(change.ownerUserId, (session) =>
          cleanupListItemNotionPage(session, notion, change.ownerUserId, change.itemId),
        );
      } else {
        await db.withUserScope(change.ownerUserId, (session) =>
          syncListItemToNotion(session, notion, change.ownerUserId, change.item),
        );
      }
    })().catch((err) => {
      log.error(`background Notion mirror crashed (the write it followed is unaffected)`, err);
    });
  };
  return run;
}
