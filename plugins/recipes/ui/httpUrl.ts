/**
 * @file plugins/recipes/ui/httpUrl.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — href-safety predicate for a recipe's source page
 * @description
 * A recipe's source_url comes from schema.org data on an imported page and is never trusted as a
 * safe href. Only http(s) URLs become links; anything else (for example a "javascript:" value)
 * returns false so the caller renders plain text instead.
 *
 * It lives on its own because two views now ask the question: RecipesView renders the recipe's own
 * "view original page" link, and MealPlanView's rows no longer link out at all — the plan links to
 * the recipe, and the recipe is the one place that knows where it came from.
 *
 * @api-declaration
 * isHttpUrl(value) — true only for a parseable http(s) URL; a type guard narrowing to string.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export function isHttpUrl(value: string | null): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
