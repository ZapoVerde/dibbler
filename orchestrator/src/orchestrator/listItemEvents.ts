/**
 * @file orchestrator/src/orchestrator/listItemEvents.ts
 * @stamp 2026-11-11
 * @architectural-role Stateful Owner — the core registry a package subscribes to for list-item changes
 * @description
 * Lists is core. Its rows are core data: `list_items` is referenced by four core tables, recipes writes
 * it directly, and the shopping list is a core surface. But a *capability built on* those rows may be
 * an add-on — Notion sync is the live example — and an add-on may not import the package that happens
 * to host Lists today (docs/modularity.md §6, rule 2: an add-on never imports another add-on).
 *
 * This module is the direction that rule allows. Lists announces "this item changed" to a core-owned
 * registry; a package subscribes to it. Neither side knows the other: Lists imports this file, the
 * package imports this file, and nothing imports a sibling.
 *
 * **Why the registry is consulted per call, not captured at construction.** The loader constructs
 * tools in directory order, so a package's `registerTools` may run before or after another's. A list
 * tool that captured its subscribers at construction would silently miss a package that subscribed
 * later. Looking them up at notify time makes the order irrelevant, which is the only property that
 * holds across a boot where directories are read in filesystem order.
 *
 * **Handlers must not be awaited.** The write that triggered the event has already committed, and the
 * tool call's latency must not depend on a third-party API. So `notifyListItemChanged` calls each
 * handler synchronously, discards its return value, and catches a synchronous throw: a subscriber that
 * fails is logged, never visible to the caller. An async handler owns its own `withUserScope`
 * transaction — it cannot borrow the caller's, because that connection is back in the pool before the
 * handler's first await resolves.
 *
 * This is deliberately not an event bus: no replay, no queue, no ordering guarantee across
 * subscribers, no persistence. A missed notification means a mirror is stale until the next edit,
 * which is the contract Notion sync already had.
 *
 * @api-declaration
 * ListItemChange — the payload: an upsert with the row's current values, or a removal by id
 * ListItemChangeHandler — (change) => void; may start async work, must not throw or be awaited
 * subscribeToListItems(handler) — returns an unsubscribe function
 * notifyListItemChanged(change) — call after the write commits; never throws
 *
 * @contract
 *   assertions:
 *     purity:          impure (module-level subscriber set)
 *     state_ownership: [the list of subscribed handlers]
 *     external_io:     []
 */

import { log } from '../io/logger.js';

/** The columns a mirror needs to represent a list item. Deliberately the same shape the old
 *  in-package sync used, so moving it out changed no behaviour. */
export interface SyncableListItem {
  itemId: string;
  itemName: string;
  listName: string;
  status: string;
  completedAt: string | null;
}

export type ListItemChange =
  | {
      kind: 'upserted';
      /** Whose workspace mirrors this row — the member who added it, which for a shared list is not
       *  necessarily the member who just changed it. */
      ownerUserId: string;
      item: SyncableListItem;
    }
  | {
      kind: 'removed';
      ownerUserId: string;
      itemId: string;
    };

export type ListItemChangeHandler = (change: ListItemChange) => void;

const handlers = new Set<ListItemChangeHandler>();

export function subscribeToListItems(handler: ListItemChangeHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

export function notifyListItemChanged(change: ListItemChange): void {
  for (const handler of handlers) {
    try {
      handler(change);
    } catch (err) {
      // A subscriber that throws synchronously must not fail the write that already succeeded.
      log.error(`a list-item subscriber threw (the write it followed is unaffected)`, err);
    }
  }
}

/** Test seam: how many subscribers are registered. Used by the verification to prove a package
 *  subscribed exactly once rather than per tool, which would multiply every external call. */
export function listItemSubscriberCount(): number {
  return handlers.size;
}
