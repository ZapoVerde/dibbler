/**
 * @file frontend/src/api/types/lists.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written response shapes for the deployment list and shopping tools
 * @description
 * The wire shapes for the deployment lists (plugins/lists): one list item, one list summary,
 * and the create/update/complete/delete/set-shares results. `ListItem` is shared by
 * get_list_items and get_shopping_list, which is why its nullable product/amount fields
 * describe both a plain list item and a reconciled shopping line.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * ListItemPriority — the three priorities a list item may carry
 * ListItem, ListSummary, ShoppingListResult — a row, a list with its sharing flags, and a
 *   whole list read back
 * AddListItemResult, UpdateListItemResult, CompleteListItemResult, DeleteListItemResult —
 *   one mutation's outcome, each carrying a found/deleted flag where the row may be absent
 * CreateListResult, DeleteListResult, UpdateListSettingsResult, SetListSharesResult — list-
 *   level mutations
 * GenerateShoppingListResult — what generating a shopping list from the meal plan produced. Lives
 *   here rather than with the recipe types in `plugins/recipes/ui/api-types.ts` because the view
 *   that renders it (ShoppingView) is core, and a core module may not import a package's UI.
 * WorkspaceMember — a member id/name pair used when naming owners and shares
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type ListItemPriority = 'P1' | 'P2' | 'P3';

// plugins/lists/src/readListItems.ts (shared by get_list_items/get_shopping_list)
export interface ListItem {
  itemId: string;
  listId: string;
  listName: string;
  listOwnerId: string;
  listOwnerName: string;
  section: string | null;
  itemName: string;
  status: 'pending' | 'done';
  priority: ListItemPriority | null;
  dueAt: string | null;
  createdAt: string;
  completedAt: string | null;
  /** The member who added this item; null only for rows that predate the attribution backfill. */
  addedBy: string | null;
  addedByName: string | null;
  /** The member who ticked it; null while pending, or for historical completions. */
  completedBy: string | null;
  completedByName: string | null;
  /** Set on reconciled rows; null on legacy free-text items. */
  productId: string | null;
  amount: number | null;
  unit: string | null;
  /** Amount in the product's buying unit (fractional; the display line is already rounded). */
  amountBase: number | null;
  /** True when the amount relied on an estimated unit factor. */
  estimated: boolean;
  /** Original ingredient wordings, joined — shown as the parenthetical when it adds information. */
  rawLine: string | null;
  /** The planned meals a generated shopping row exists for (e.g. ["Kale Salad", "Stir Fry"]).
   *  Empty for items a person added directly. This is what makes a row removable knowingly. */
  neededFor: string[];
}

// plugins/lists/src/getShoppingListTool.ts
export interface ShoppingListResult {
  listId: string;
  listName: string;
  items: ListItem[];
}

// plugins/lists/src/addListItemTool.ts
export interface AddListItemResult {
  itemId: string;
  listId: string;
  listName: string;
  itemName: string;
  productId: string;
  priority: ListItemPriority | null;
  dueAt: string | null;
  listWasCreated: boolean;
  merged: boolean;
}

// plugins/lists/src/updateListItemTool.ts
export type UpdateListItemResult =
  | { found: false; itemId: string }
  | { found: true; itemId: string; itemName: string; priority: ListItemPriority | null; dueAt: string | null };

// plugins/lists/src/completeListItemTool.ts
export type CompleteListItemResult =
  | { completed: true; itemId: string; listId: string; itemName: string }
  | { completed: false; reason: string };

// plugins/lists/src/createListTool.ts
export interface CreateListResult {
  listId: string;
  name: string;
  created: boolean;
}

// plugins/lists/src/deleteListItemTool.ts
export interface DeleteListItemResult {
  deleted: boolean;
}

// plugins/lists/src/deleteListTool.ts
export type DeleteListResult =
  | { deleted: false; reason: string }
  | { deleted: true; listId: string; name: string; itemsDeleted: number };

// plugins/lists/src/getListsTool.ts
export interface ListSummary {
  listId: string;
  name: string;
  tags: string[];
  showPriority: boolean;
  showDueDates: boolean;
  ownerId: string;
  ownerName: string;
  /** Member ids this list is shared with (empty = private). */
  sharedWith: string[];
  sharedWithNames: string[];
  isOwner: boolean;
}

// plugins/lists/src/updateListSettingsTool.ts
export interface UpdateListSettingsResult {
  listId: string;
  name: string;
  showPriority: boolean;
  showDueDates: boolean;
}

// orchestrator/src/tools/listMembersTool.ts
export interface WorkspaceMember {
  userId: string;
  name: string;
}

// plugins/lists/src/setListSharesTool.ts
export type SetListSharesResult =
  | {
      updated: true;
      listId: string;
      name: string;
      sharedWith: string[];
      sharedWithNames: string[];
    }
  | { updated: false; reason: string };

// plugins/recipes/src/shoppingListFromMealPlanTool.ts — shaped by that package's tool, consumed by
// core's ShoppingView, which is why it lives here rather than beside the recipe shapes.
export interface GenerateShoppingListResult {
  listName: string;
  /** The window this run actually covered, so a view can name the dates rather than say "this
   *  week" — a rolling window's days are not inferable from the day the button was pressed. */
  range: { from: string; to: string };
  itemsAdded: string[];
  itemsSkipped: string[];
  mealsConsidered: number;
  /** Meals in the range already shopped for, so this run added nothing for them. */
  mealsAlreadyGenerated: string[];
  /** Meals whose ingredients could not be structured; their entry stays ungenerated and retries. */
  mealsWithErrors: string[];
  /** Meals that parsed fine but have no numeric serving count, so they contributed no rows. */
  mealsWithoutServings: string[];
}
