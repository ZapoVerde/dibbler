/**
 * @file plugins/recipes/src/shoppingLines.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — flattens scaled ingredients into buying-side lines
 * @description
 * The small pure transformations between "a week of scaled recipe ingredients" and "the items the
 * reconciler sees": flatten the per-meal arrays into one line list, de-duplicate the ingredient
 * wordings (with every unit they appeared in), and index the product catalog by both canonical
 * name and alias. Split out of shoppingListFromMealPlanTool.ts so that IO wrapper stays about
 * sequencing, per principles §8/§10.
 *
 * @api-declaration
 * flattenLines(meals) — one ShoppingLine per structured ingredient, tagged with its planned meal
 * groupItems(lines) — normalized wording -> {item, units, raws}, first-seen order
 * catalogLookup(catalog) — normalized name/alias -> Product
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ItemToAssign } from './canonicalizeShoppingItems.js';
import type { ScaledIngredient } from './recipeIngredientSchema.js';
import { normalizeProductName, normalizeUnit } from './shoppingFormat.js';
import type { Product, ShoppingLine } from './shoppingTypes.js';

/** One planned meal's already-scaled ingredients, with the name a shopper would recognise and the
 *  plan entry they belong to. */
export interface PlannedMealIngredients {
  mealName: string;
  planEntryId: string;
  ingredients: ScaledIngredient[];
}

export function flattenLines(meals: PlannedMealIngredients[]): ShoppingLine[] {
  const lines: ShoppingLine[] = [];
  for (const meal of meals) {
    for (const ing of meal.ingredients) {
      if (!ing.item.trim()) continue;
      lines.push({
        item: ing.item,
        amount: ing.scalable ? ing.amount : null,
        unit: ing.unit,
        raw: ing.raw,
        meal: meal.mealName,
        planEntryId: meal.planEntryId,
      });
    }
  }
  return lines;
}

export function groupItems(lines: ShoppingLine[]): Map<string, ItemToAssign> {
  const byItem = new Map<string, ItemToAssign>();
  for (const line of lines) {
    const key = normalizeProductName(line.item);
    if (!key) continue;
    if (!byItem.has(key)) byItem.set(key, { item: line.item, units: [], raws: [] });
    const entry = byItem.get(key)!;
    if (line.unit) {
      const unit = normalizeUnit(line.unit);
      if (unit && !entry.units.includes(unit)) entry.units.push(unit);
    }
    if (!entry.raws.includes(line.raw)) entry.raws.push(line.raw);
  }
  return byItem;
}

export function catalogLookup(catalog: Product[]): Map<string, Product> {
  const lookup = new Map<string, Product>();
  for (const product of catalog) {
    lookup.set(normalizeProductName(product.name), product);
    for (const alias of product.aliases) lookup.set(normalizeProductName(alias), product);
  }
  return lookup;
}
