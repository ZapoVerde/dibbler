/**
 * @file plugins/recipes/src/shoppingTypes.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — shared shapes only, no behavior
 * @description
 * The vocabulary the shopping reconciliation moves between its modules: the canonical product
 * catalog, the ingredient lines flattened out of a meal plan, the LLM's per-line assignment, and
 * the reconciled item that becomes one row on the Shopping list. Kept separate from
 * recipeIngredientSchema.ts because these are buying-side shapes, not recipe-side ones.
 *
 * @api-declaration
 * Product, ShoppingLine, LineAssignment, ReconciledShoppingItem — see inline docs
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

export interface Product {
  productId: string;
  name: string;
  /** The unit the shopping list is denominated in ("bulb", "each", "bunch", "gram", ...). */
  buyingUnit: string;
  /** measurement/count unit -> how many buying units one of them is. */
  unitFactors: Record<string, number>;
  pantry: boolean;
  aliases: string[];
}

export interface ShoppingLine {
  /** The structured ingredient's `item`, e.g. "garlic" or "red onion". */
  item: string;
  amount: number | null;
  unit: string | null;
  /** The original ingredient wording, kept verbatim as provenance. */
  raw: string;
  /** The planned meal this line came from ("Kale Salad"), so a shopper can see which meal needs
   *  the row — and therefore which meal to remove when the row is not wanted. Null when the caller
   *  has no meal context (manual adds never go through this path). */
  meal: string | null;
  /** That meal's plan entry id, which is the identity removal works from. The name is for reading;
   *  two planned helpings of the same recipe share a name and must stay distinguishable. */
  planEntryId: string | null;
}

/** One per ShoppingLine, index-aligned — the model's own assignment for that line. */
export interface LineAssignment {
  productName: string;
  buyingUnit: string;
  /** Factors the model supplied. Only new keys are treated as estimates. */
  factors: Record<string, number>;
  pantry: boolean;
}

export interface ReconciledShoppingItem {
  productId: string;
  productName: string;
  buyingUnit: string;
  /** Summed fractionally in buying units; null when nothing on the line was scalable. */
  amountBase: number | null;
  /** True when amountBase relied on a factor the model had to estimate. */
  estimated: boolean;
  pantry: boolean;
  /** Original wordings that contributed, first-seen order, de-duplicated. */
  provenance: string[];
  /** Planned meals that contributed, de-duplicated by name — one recipe planned twice is one name.
   *  This is what a person reads ("Needed for Kale Salad, Stir Fry"). */
  meals: string[];
  /** Every plan entry behind those names, ids only. Removal matches on these, so clearing one of
   *  two planned helpings of the same recipe leaves the other's shopping intact. */
  entryIds: string[];
}
