/**
 * @file frontend/src/views/shoppingViewFormat.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — shopping-list section grouping and provenance derivations for ShoppingView
 * @description
 * The derivations ShoppingView's render tree needs, lifted out of the view: items bucketed by
 * their section (absent section = '', insertion order retained), the parenthetical provenance
 * shown after an item's name, and the sentence naming the planned meals a generated row exists for.
 * All are pure — input in, derived value out — with no state, fetching, or mutation.
 *
 * provenanceFor encodes a de-duplication rule: the parenthetical only appears when the original
 * wording says something the headline does not, so a raw line identical to the item name (ignoring
 * case and surrounding whitespace) yields null and the row stays clean.
 *
 * neededForText answers a different question from provenanceFor: not "what wording produced this
 * amount" but "which meal put this on the list". A reconciled line has lost that, so the server
 * records it (list_items.needed_for) and this turns it into the one line a person needs to decide
 * whether removing the row is safe.
 *
 * @api-declaration
 * groupBySection(items) — Map of section label ('' when absent) to its items.
 * provenanceFor(item) — the trimmed raw line when it differs from itemName, otherwise null.
 * neededForText(item) — "Needed for Kale Salad, Stir Fry", or null when no meal needs the row.
 *
 * `formatDateRange` (the window a generation run covered) lives in `lib/dateRange.ts`: the Meal Plans
 * view needs the same formatting, and a package may import core's `lib/` while neither may import the
 * other's views. One implementation for core, with the package's copy asserted equal by
 * verify-meal-plan-week.mjs.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ListItem } from '../api/types';

export function groupBySection(items: ListItem[]): Map<string, ListItem[]> {
  const groups = new Map<string, ListItem[]>();
  for (const item of items) {
    const key = item.section ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return groups;
}

/** The parenthetical only appears when the original wording says something the headline doesn't. */
export function provenanceFor(item: ListItem): string | null {
  const raw = item.rawLine?.trim();
  if (!raw) return null;
  if (raw.toLowerCase() === item.itemName.toLowerCase()) return null;
  return raw;
}

/** Which planned meals this row exists for. Null when it is a plain item, so `neededFor` being
 *  empty is the signal that removing it only removes a person's own entry. Blank names are dropped
 *  rather than rendered: "Needed for , Stir Fry" is worse than saying nothing. */
export function neededForText(item: ListItem): string | null {
  const meals = (item.neededFor ?? []).map((meal) => meal.trim()).filter(Boolean);
  if (meals.length === 0) return null;
  return `Needed for ${meals.join(', ')}`;
}
