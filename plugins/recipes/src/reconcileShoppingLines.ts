/**
 * @file plugins/recipes/src/reconcileShoppingLines.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — groups ingredient lines into one buying line per product
 * @description
 * The arithmetic half of docs/shopping-list.md. Every input line has already been assigned to a
 * product (deterministically or by canonicalizeShoppingItems.ts) and every product carries its
 * buying unit and factors; this turns that into the small set of rows the shopper actually sees.
 *
 * It only does the derivation those inputs imply: resolve a unit to a factor, multiply, sum per
 * product, collect provenance. It does not decide which product a wording means (the LLM/deterministic
 * matcher does) and does not choose display rounding (shoppingFormat.ts does). A line whose unit has
 * no factor contributes no amount but still contributes its wording, so "1 bunch kale + 2 cups" is
 * visible as a purchase line even when the cups cannot be converted to bunches.
 *
 * Pantry products are dropped from the result: they were reconciled (so the vocabulary learns them)
 * but are not things to buy.
 *
 * Each row also collects the planned meals its lines came from. That is the same single fold over
 * the same lines, and it is what makes a row removable: "1 bunch Kale" alone does not say whether to
 * drop the kale salad or the stir fry.
 *
 * @api-declaration
 * reconcileShoppingLines(lines, assignments) — one ReconciledShoppingItem per non-pantry product,
 *   in first-seen order, with a fractional amountBase, provenance, the meals that need it and the
 *   plan entry ids behind those names
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { metricFactor, normalizeProductName, normalizeUnit } from './shoppingFormat.js';
import type { Product, ReconciledShoppingItem, ShoppingLine } from './shoppingTypes.js';
export interface ResolvedAssignment {
  product: Product;
  /** Units whose factor came from this batch's estimate, so the row can say "~". */
  estimatedUnits: string[];
}

export function reconcileShoppingLines(
  lines: ShoppingLine[],
  assignments: Map<string, ResolvedAssignment>,
): ReconciledShoppingItem[] {
  const order: string[] = [];
  const groups = new Map<string, ReconciledShoppingItem>();

  for (const line of lines) {
    const assignment = assignments.get(normalizeProductName(line.item));
    if (!assignment) continue;

    const { product, estimatedUnits } = assignment;
    const key = product.productId;
    if (!groups.has(key)) {
      groups.set(key, {
        productId: product.productId,
        productName: product.name,
        buyingUnit: product.buyingUnit,
        amountBase: null,
        estimated: false,
        pantry: product.pantry,
        provenance: [],
        meals: [],
        entryIds: [],
      });
      order.push(key);
    }
    const group = groups.get(key)!;

    const unit = line.unit ? normalizeUnit(line.unit) : null;
    let factor: number | null = null;
    if (unit !== null) {
      if (unit === normalizeUnit(product.buyingUnit)) factor = 1;
      else factor = product.unitFactors[unit] ?? metricFactor(unit, product.buyingUnit);
    }

    if (line.amount !== null && factor !== null) {
      group.amountBase = (group.amountBase ?? 0) + line.amount * factor;
      if (unit !== null && factor !== 1 && estimatedUnits.includes(unit)) group.estimated = true;
    }

    if (!group.provenance.includes(line.raw)) group.provenance.push(line.raw);
    // The label is for reading, so it is de-duplicated: two planned helpings of one recipe are one
    // name. The id is for identity, so every entry is kept — clearing one must not clear the other.
    if (typeof line.meal === 'string' && line.meal !== '' && !group.meals.includes(line.meal)) {
      group.meals.push(line.meal);
    }
    if (line.planEntryId && !group.entryIds.includes(line.planEntryId)) {
      group.entryIds.push(line.planEntryId);
    }
  }

  return order.map((key) => groups.get(key)!).filter((item) => !item.pantry);
}
