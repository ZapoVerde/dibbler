/**
 * @file plugins/recipes/src/mealLabel.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — the canonical form of a meal plan entry's label
 * @description
 * meal_label is free text ("Breakfast", "Lunch", null meaning dinner). The plan upserts on
 * (user_id, planned_date, meal_label), so the label's *spelling* is part of the entry's identity:
 * without normalisation, "Dinner" and "dinner" were two rows on the same date, and " Lunch" was a
 * third. Storage keeps the workspace's own capitalisation — the first write wins and replanning
 * leaves the label alone — but comparison happens on the normalised form, so case and stray
 * whitespace can never split one slot into several.
 *
 * An empty or whitespace-only label normalises to null, which is the documented "this is dinner"
 * default rather than an entry that merely looks unlabelled.
 *
 * @api-declaration
 * normalizeMealLabel(raw) — trimmed, whitespace-collapsed label text, or null when absent/blank
 * mealLabelKey(raw) — the comparison key (normalizeMealLabel, lower-cased), or null
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export function normalizeMealLabel(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return trimmed === '' ? null : trimmed;
}

export function mealLabelKey(raw: string | null | undefined): string | null {
  const normalized = normalizeMealLabel(raw);
  return normalized === null ? null : normalized.toLowerCase();
}
