/**
 * @file plugins/recipes/ui/recipeFormat.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — the display strings and portable text a recipe renders as
 * @description
 * The recipe page needs two kinds of derived string and no others: the small meta line under the
 * title, and a portable rendering of the whole recipe for "copy" and "download". Both are here
 * rather than in the view so they can be tested in Node and so the view holds no formatting of its
 * own.
 *
 * The Markdown renderer is the one place the recipe's structure has to survive a round trip out of
 * the app. It emits exactly what a person would paste into a chat or a notebook: the name, the meta
 * line, the tags, then the ingredients and the numbered steps. Nothing is inferred and nothing is
 * reordered — an ingredient that had no amount is written as it was stored (its `raw` line when it
 * was never structured), because the point of the copy is fidelity, not tidiness.
 *
 * @api-declaration
 *   metaLine(detail) — "prep 20 min · cook 35 min · serves 4", or '' when nothing is known
 *   recipeToMarkdown(detail) — the whole recipe as portable Markdown
 *   ingredientLine(ing) — one ingredient, amount and item joined the way the page renders it
 *   ratingLabel(value) — "4 stars", "Unrated"; the one phrasing of a score, shared by the stars
 *     control and the meal plan rather than written twice
 *   compactRating(value) — "4★", "Unrated"; the same score where five glyphs do not fit
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeDetailResult, RecipeIngredient, ScaledIngredient } from './api-types';

type FoundRecipe = Extract<RecipeDetailResult, { found: true }>;
type AnyIngredient = RecipeIngredient | ScaledIngredient;

/** The one phrasing of a rating, so a card, the page, the plan and a screen reader all say the same
 *  thing. Lives here rather than in RatingStars.tsx because a `.tsx` module cannot be loaded by the
 *  Node check without a JSX transform, and this is the part worth testing. */
export function ratingLabel(value: number | null): string {
  if (value === null) return 'Unrated';
  return `${value} ${value === 1 ? 'star' : 'stars'}`;
}

/**
 * The short form for a place with no room for five glyphs — a meal plan row, where the name, the
 * serving count and two actions already share one line. "3★" rather than "★★★☆☆": at that width the
 * hollow stars are the expensive part and the count is what is being read.
 *
 * Only for a **read-only** display. The control stays five tappable stars wherever it is offered,
 * because "set it to 4" needs four distinct targets. Null keeps the word, since "0★" would read as a
 * score.
 */
export function compactRating(value: number | null): string {
  return value === null ? 'Unrated' : `${value}★`;
}

/**
 * One ingredient as a line of text: "2 cups flour", or just the item when there is no amount.
 *
 * This deliberately does not import `displayAmount`/`displayItem` from recipesViewFormat.ts. Those
 * two are shared with the view for the scaled shape (`amountDisplay`, a unit already formatted
 * server-side), while everything here is the plain detail shape, where amount and unit simply join.
 * Importing across would also make this module unloadable by the Node check that exercises it — a
 * value import between two `.ts` files needs an extension Node's ESM loader only accepts with a
 * compiler flag the app's build does not set.
 */
function amountOf(ing: AnyIngredient): string | null {
  if ('amountDisplay' in ing && ing.amountDisplay !== null) return ing.amountDisplay;
  if (ing.amount === null) return null;
  return ing.unit ? `${ing.amount} ${ing.unit}` : String(ing.amount);
}

export function ingredientLine(ing: AnyIngredient): string {
  const amount = amountOf(ing);
  const item = ing.modifier ? `${ing.item}, ${ing.modifier}` : ing.item;
  return amount ? `${amount} ${item}` : item;
}

/** The quiet line under the title. Each part is optional and absent parts are dropped rather than
 *  rendered as "undefined" — a recipe imported from a page that gave no times has no times. */
export function metaLine(detail: FoundRecipe): string {
  return [
    detail.prepTime && `prep ${detail.prepTime}`,
    detail.cookTime && `cook ${detail.cookTime}`,
    detail.servings && `serves ${detail.servings}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The whole recipe as Markdown. Sections (instruction groups) become their own `###` headings with
 * a numbered list under each; an ungrouped step becomes a numbered item in the flat list. That
 * mirrors the page's own structure, so the copy reads the same as the recipe looks.
 */
export function recipeToMarkdown(detail: FoundRecipe): string {
  const out: string[] = [`# ${detail.mealName}`];

  const meta = metaLine(detail);
  if (meta) out.push('', `_${meta}_`);
  if (detail.tags.length > 0) out.push('', detail.tags.map((t) => `#${t.replace(/\s+/g, '-')}`).join(' '));
  if (detail.sourceUrl) out.push('', `Source: ${detail.sourceUrl}`);

  out.push('', '## Ingredients');
  if (detail.ingredients.length === 0) out.push('', '_No ingredients recorded._');
  for (const ing of detail.ingredients) out.push(`- ${ingredientLine(ing)}`);

  out.push('', '## Instructions');

  // Instructions are a mixed array: loose steps and {section, steps} groups, in the order they were
  // written. Walk it once so a loose step before a group stays before it.
  let loose: string[] = [];
  const flushLoose = () => {
    if (loose.length === 0) return;
    out.push('');
    loose.forEach((step, i) => out.push(`${i + 1}. ${step}`));
    loose = [];
  };

  if (detail.instructions.length === 0) out.push('', '_No instructions recorded._');
  for (const entry of detail.instructions) {
    if (typeof entry === 'string') {
      loose.push(entry);
      continue;
    }
    flushLoose();
    out.push('', `### ${entry.section}`);
    entry.steps.forEach((step, i) => out.push(`${i + 1}. ${step}`));
  }
  flushLoose();

  out.push('');
  return out.join('\n');
}
