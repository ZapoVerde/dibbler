/**
 * @file plugins/recipes/ui/recipesViewFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — ingredient display and base-servings derivation for RecipesView
 * @description
 * The three small derivations RecipesView's render tree needs, lifted out of the view: how an
 * ingredient line's amount reads, how its item and prep modifier recombine, and which base-servings
 * number the scale control should trust. Every function is input in, a display value out, with no
 * state, fetching, or mutation; the view and any presentational child share one definition.
 *
 * Two non-obvious server contracts are encoded here. scale_recipe's ScaledIngredient carries an
 * amountDisplay string whose unit is already formatted server-side, so it is returned as-is rather
 * than having a unit appended again; get_recipe's plain RecipeIngredient has no amountDisplay, so
 * amount and unit are glued together locally. The base-servings preference is deliberate:
 * scale_recipe can self-heal a base_servings get_recipe never saw, so the fresh scaled value wins
 * over the detail snapshot.
 *
 * @api-declaration
 * displayAmount(ing) — "amount unit" (or amountDisplay as-is), or null when there is no amount.
 * displayItem(ing) — the item, comma-joined with its prep modifier when present.
 * effectiveBaseServings(detail, scaled) — the freshest base-servings count, or null when unknown.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeDetailResult, RecipeIngredient, ScaleRecipeResult, ScaledIngredient } from './api-types';

// A line's amount/unit, formatted for the "amount | ingredient" default display. scale_recipe's
// ScaledIngredient carries amountDisplay — a complete string with its own (possibly promoted, e.g.
// g -> kg or tbsp -> cup) unit already baked in by formatIngredientAmount.ts server-side, so it's
// returned as-is rather than having a unit appended again here. get_recipe's plain RecipeIngredient
// (shown only while scale_recipe hasn't resolved yet) has no amountDisplay at all, so that case
// still glues the raw amount + unit together itself.
export function displayAmount(ing: RecipeIngredient | ScaledIngredient): string | null {
  if (ing.amount === null) return null;
  if ('amountDisplay' in ing && ing.amountDisplay !== null) return ing.amountDisplay;
  return ing.unit ? `${ing.amount} ${ing.unit}` : String(ing.amount);
}

// modifier is a prep instruction ("peeled and smashed") separated from item ("garlic") server-side
// (structureIngredientsWithLlm.ts) — recombined here only for display, comma-joined the way a
// recipe would actually read it.
export function displayItem(ing: RecipeIngredient | ScaledIngredient): string {
  return ing.modifier ? `${ing.item}, ${ing.modifier}` : ing.item;
}

// get_recipe's detail.baseServings is a snapshot from whenever it was fetched -- but scale_recipe
// (fired alongside it, same load) can complete its own lazy-structuring backfill a moment later
// and persist a base_servings get_recipe never saw (e.g. a freshly-imported recipe whose eager
// structuring attempt failed, then self-healed via scale_recipe's own retry). Preferring scaled's
// fresher value here means the scale control doesn't stay hidden until the next navigation/refresh.
export function effectiveBaseServings(detail: RecipeDetailResult | null, scaled: ScaleRecipeResult | null): number | null {
  if (scaled?.found && scaled.scaled) return scaled.baseServings;
  return detail?.found ? detail.baseServings : null;
}
