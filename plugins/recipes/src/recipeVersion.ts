/**
 * @file plugins/recipes/src/recipeVersion.ts
 * @stamp 2026-12-01
 * @architectural-role Pure Function — the version shape, its label, and what counts as an edit
 * @description
 * A version is a frozen snapshot of a recipe, and this module is everything about one that needs no
 * database: what goes into the snapshot, what a version is called on screen, and whether a given
 * update is the kind of change that deserves a new version at all.
 *
 * Three decisions live here rather than being scattered through the tools that write versions:
 *
 *  - **What a snapshot contains.** The recipe as a person wrote it: ingredient LINES (strings), the
 *    instruction array, tags and the three time fields. Not the structured amount/unit/item form —
 *    that is a derived cache (see db/migrations/0153's preamble for the three reasons, the first of
 *    which is that update_recipe cannot accept it back).
 *  - **What counts as an edit.** Name, ingredients, instructions, tags, times and servings. NOT the
 *    favourite star and NOT the rating: those describe what you think of the recipe, not what it is,
 *    and a history full of "starred this" buries the "two carrots" entry that matters. Nor does a
 *    structural change (first-run ingredient structuring) count — that is the same recipe described
 *    more precisely, and recording it would attribute an edit to whoever happened to scale it.
 *  - **What a version is called.** Its number, plus its name when it has one. Numbering is by
 *    creation order and never reuses a number, because lineage numbering would have to invent an
 *    answer for an abandoned detour: promote Fennel over Stew 2 and the next edit is Stew 4.
 *
 * @api-declaration
 *   RecipeSnapshot — {ingredients: string[], instructions, tags, prepTime, cookTime, servings}
 *   snapshotOf(row) — the snapshot for a stored recipe row, ingredients as raw lines
 *   versionLabel(versionNo, name) — "Stew 2 · Fennel", or "Stew 2"
 *   editedFields(before, patch) — which content fields an update actually touches
 *   needsVersion(patch) — true when an update changes the recipe as opposed to opinions about it
 *   nextVersionNo(existing) — the next number to hand out, given the ones already used
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** One instruction entry, matching what the `recipes_meals.instructions` jsonb holds. */
export type StoredInstruction = string | { section: string; steps: string[] };

export interface RecipeSnapshot {
  /** Ingredient lines as written. Never the structured form. */
  ingredients: string[];
  instructions: StoredInstruction[];
  tags: string[];
  prepTime: string | null;
  cookTime: string | null;
  servings: string | null;
}

/** The content fields a version records. Everything not listed here is an opinion about the recipe
 *  (favourite, rating) or a derived cache (structure version, base servings). */
const CONTENT_FIELDS = ['mealName', 'ingredients', 'instructions', 'tags', 'prepTime', 'cookTime', 'servings'] as const;

export type ContentField = (typeof CONTENT_FIELDS)[number];

/** One ingredient element as stored, of which there are three shapes: a legacy string, the current
 *  structured object, or something malformed. Only the text matters here. */
function rawLineOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>).raw === 'string') {
    return (value as Record<string, unknown>).raw as string;
  }
  return String(value);
}

/**
 * The snapshot for a stored row. Ingredients are reduced to their raw lines whatever shape they are
 * stored in, so a recipe written before this feature and one written after produce the same kind of
 * snapshot — which is what makes them comparable, and what lets a restore go back through
 * `update_recipe`'s text-only contract.
 */
export function snapshotOf(row: {
  ingredients: unknown[];
  instructions: unknown[];
  tags: string[];
  prep_time: string | null;
  cook_time: string | null;
  servings: string | null;
}): RecipeSnapshot {
  return {
    ingredients: row.ingredients.map(rawLineOf),
    instructions: row.instructions as StoredInstruction[],
    tags: row.tags,
    prepTime: row.prep_time,
    cookTime: row.cook_time,
    servings: row.servings,
  };
}

/**
 * What a version is called. The number always; the name when there is one, after a middle dot so the
 * two read as one label rather than "Fennel (2)" — the number is the identity and the name is the
 * handle, and the order says so.
 */
export function versionLabel(versionNo: number, name: string | null): string {
  return name ? `v${versionNo} · ${name}` : `v${versionNo}`;
}

/** Which content fields an update touches, ignoring opinion fields and undefined values. */
export function editedFields(patch: Record<string, unknown>): ContentField[] {
  return CONTENT_FIELDS.filter((field) => patch[field] !== undefined);
}

/**
 * Whether an update deserves a new version. `isFavorite` and `rating` are deliberately absent: they
 * are opinions, and an opinion change is not a new version of the dish. (Rating moves to the version
 * in this migration's reasoning — a verdict belongs to the thing you tasted — but writing one still
 * does not mint a version; it annotates the one you are looking at.)
 */
export function needsVersion(patch: Record<string, unknown>): boolean {
  return editedFields(patch).length > 0;
}

/**
 * The next version number. Taken from the numbers already used rather than a count, so a deleted or
 * rolled-back version can never make two versions share a number — numbers are identities, and
 * reusing one would make "v3" ambiguous between two different recipes.
 */
export function nextVersionNo(existing: readonly number[]): number {
  return existing.reduce((max, n) => (n > max ? n : max), 0) + 1;
}
