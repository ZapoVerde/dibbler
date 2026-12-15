/**
 * @file plugins/recipes/ui/recipeBoard.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Function — query, tag-facet, filter and sort for the recipes landing board
 * @description
 * The landing board's whole decision surface, lifted out of the view so it can be exercised in Node
 * (verify-recipes-ui.mjs) and so the view reads as state plus a render tree.
 *
 * Everything here is deliberately client-side. The workspace's recipe library is small — tens of
 * rows, not thousands — and the tag chips have to show counts, which means reading every row anyway;
 * a server round-trip per keystroke would be slower than filtering what is already in memory, and a
 * server-side count would have to be re-derived for every query. This is filtering and sorting, not
 * judgement: no ranking, no inference, no "probably what you meant" (principles §2). A token
 * either appears in the name or a tag, or the row is out.
 *
 * Three choices worth knowing:
 *
 *  - **Text tokens AND together.** "chicken quick" means both, not either.
 *  - **A tag is in one of three states, not two.** A tag you have not touched constrains nothing;
 *    clicking it once *requires* it, clicking again *excludes* it, and a third click clears it. That
 *    is the difference between "show me the Italian ones" and "show me anything but the Italian
 *    ones", and a two-state chip can only ever say the first. Include tags AND together (a recipe
 *    must carry all of them); exclude tags OR together (it must carry none). A tag cannot be both,
 *    because cycling is the only way to set it.
 *  - **An unrated recipe is not a zero.** `rating` is 1-5 or null, and null means "nobody has scored
 *    this yet". Every rating filter therefore states which side of that line it wants: "4+" and
 *    "1-2 stars" both exclude the unrated, and "Unrated" exists so they can be found on purpose.
 *    Treating null as 0 would rank every new recipe as the worst thing in the library.
 *
 * The tag list is built from a **different** set of recipes than the result list, and that asymmetry
 * is deliberate. Facet counts ignore the text query and the includes — otherwise the chips would
 * shuffle under your hands as you type, and an included tag could hide the very tag you wanted to
 * switch to. But they **do** drop the recipes an exclusion removed: once a recipe is out, offering a
 * tag that only it carried is offering a dead end, so excluding "Slow" retires the tags that lived
 * only on the slow recipes. A tag you have actively filtered on is always kept visible, or you could
 * not undo it.
 *
 * Matching ignores case and accents: "pâté" and "pate" are the same word to a person typing on a
 * phone keyboard, and nothing here is trying to be clever about diacritics.
 *
 * @api-declaration
 *   recipeSortKeys() — the board's sort options, in the order it offers them
 *   ratingFilterKeys() — the board's rating-filter options, in the order it offers them
 *   matchRecipes(recipes, filters) — the filtered list, unsorted
 *   tagFacets(recipes, filters) — every tag the surviving recipes carry, with counts, most-used first
 *   searchTags(tags, query) — the tags matching a filter query, for the tag picker's own box
 *   sortRecipes(recipes, sort) — the filtered list in display order
 *   sameTag(a, b) — case-insensitive tag identity, used by everything that compares tags
 *   normaliseText(s) — case- and accent-folded text, the one matching primitive
 *   tagStateOf(filters, tag) — 'off' | 'include' | 'exclude' for one tag
 *   cycleTag(filters, tag) — the next filter list after clicking that tag
 *   withTagState(filters, tag, state) — set one tag's state outright
 *   matchesRating(recipe, filter) — whether one recipe passes the rating filter
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeSummary } from './api-types';

export type RecipeSort = 'name' | 'newest' | 'rating';

/** What a tag does to the result set. `off` is the absence of a filter, not a third filter. */
export type TagState = 'off' | 'include' | 'exclude';

/** One tag's current effect. The list keeps only tags that are not `off`, so its length is the
 *  number of active tag filters. */
export interface TagFilter {
  tag: string;
  state: 'include' | 'exclude';
}

/**
 * The rating bands the board offers.
 *
 * `any` and `unrated` are the two ends of "have I actually judged this?", and `low` is the one that
 * answers the question that started the rating: which recipes does the deployment not want to cook
 * again? A band rather than a "minimum stars" number because the useful questions are coarse —
 * "the good ones", "the ones we didn't like", "the ones nobody has tried" — and a 1-5 dial with a
 * threshold control would offer twenty answers to a question that has three.
 */
export type RatingFilter = 'any' | '4+' | '3+' | 'low' | 'unrated';

export interface BoardFilters {
  /** The search box's text. Empty means no text constraint. */
  query: string;
  tags: readonly TagFilter[];
  favouriteOnly: boolean;
  rating: RatingFilter;
}

/**
 * Case- and accent-folded text. NFD splits "é" into "e" + a combining mark, which the range strips;
 * lower-casing after that is what makes "Pâté" match "pate".
 */
export function normaliseText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Tag identity. Tags are free text, so "Mains" and "mains" are one tag everywhere. */
export function sameTag(a: string, b: string): boolean {
  return normaliseText(a) === normaliseText(b);
}

function hasTag(recipe: RecipeSummary, tag: string): boolean {
  return recipe.tags.some((t) => sameTag(t, tag));
}

/** The current state of one tag, from the filter list. */
export function tagStateOf(filters: readonly TagFilter[], tag: string): TagState {
  return filters.find((f) => sameTag(f.tag, tag))?.state ?? 'off';
}

/**
 * The filter list after clicking one tag: off → include → exclude → off.
 *
 * The order is deliberate. The first click is the one a person makes most often ("just the Italian
 * ones") and the one they expect to be a filter, so it includes. Excluding is the deliberate second
 * intent, and it is one click further away because it is the rarer one. A clear third click means a
 * mis-click never needs a different control to undo.
 *
 * The tag kept in the list is the spelling that was clicked, so the active-filter line reads the way
 * the chip did — and a tag already filtered under a different spelling is replaced rather than
 * duplicated.
 */
export function cycleTag(filters: readonly TagFilter[], tag: string): TagFilter[] {
  const current = tagStateOf(filters, tag);
  const without = filters.filter((f) => !sameTag(f.tag, tag));
  if (current === 'off') return [...without, { tag, state: 'include' }];
  if (current === 'include') return [...without, { tag, state: 'exclude' }];
  return without;
}

/** Set one tag's state outright — the phone sheet offers include and exclude as separate controls, so
 *  it never has to explain a cycle. `off` removes the tag. */
export function withTagState(
  filters: readonly TagFilter[],
  tag: string,
  state: TagState,
): TagFilter[] {
  const without = filters.filter((f) => !sameTag(f.tag, tag));
  return state === 'off' ? without : [...without, { tag, state }];
}

/** Whether one recipe's rating passes the band. Null (unrated) passes only `any` and `unrated`. */
export function matchesRating(recipe: RecipeSummary, filter: RatingFilter): boolean {
  const rating = recipe.rating;
  switch (filter) {
    case 'any':
      return true;
    case '4+':
      return rating !== null && rating >= 4;
    case '3+':
      return rating !== null && rating >= 3;
    case 'low':
      return rating !== null && rating <= 2;
    case 'unrated':
      return rating === null;
  }
}

/** The searchable text of one recipe: its name and its tags. Ingredients are not in the summary
 *  payload, so a body search would need its own query — deliberately not part of this board. */
function searchableText(recipe: RecipeSummary): string {
  return normaliseText([recipe.mealName, ...recipe.tags].join(' '));
}

function tokens(query: string): string[] {
  return normaliseText(query).split(/\s+/).filter(Boolean);
}

/**
 * The recipes the board is still considering, before the text query and includes are applied.
 *
 * This is what the tag list is built from, and it is also the first half of `matchRecipes`. Keeping
 * it a named step is what makes the "excluding a tag retires its tags" rule one line rather than a
 * special case inside the facet builder.
 */
function survivingPool(recipes: readonly RecipeSummary[], filters: BoardFilters): RecipeSummary[] {
  const excluded = filters.tags.filter((f) => f.state === 'exclude').map((f) => f.tag);
  return recipes.filter((recipe) => {
    if (filters.favouriteOnly && !recipe.isFavorite) return false;
    if (!matchesRating(recipe, filters.rating)) return false;
    // An exclusion is subtractive: the recipe leaves the pool entirely, so nothing derived from the
    // pool (including the tag list) can offer it again.
    if (excluded.some((tag) => hasTag(recipe, tag))) return false;
    return true;
  });
}

export function matchRecipes(
  recipes: readonly RecipeSummary[],
  filters: BoardFilters,
): RecipeSummary[] {
  const needles = tokens(filters.query);
  const included = filters.tags.filter((f) => f.state === 'include').map((f) => f.tag);
  return survivingPool(recipes, filters).filter((recipe) => {
    if (!included.every((tag) => hasTag(recipe, tag))) return false;
    if (needles.length === 0) return true;
    const haystack = searchableText(recipe);
    // Every token must appear somewhere. Substring rather than word-prefix: "parm" finding
    // "Parmigiana" is the whole point.
    return needles.every((needle) => haystack.includes(needle));
  });
}

export interface TagFacet {
  /** The most common spelling of the tag in the library, so the chip reads as the deployment wrote it. */
  tag: string;
  count: number;
}

/**
 * Every tag the surviving recipes carry, with counts, most-used first then alphabetical.
 *
 * Built from `survivingPool`, not from the whole library and not from the final result:
 *
 *  - An **excluded** tag's recipes have left, so a tag that lived only on them is gone too — the
 *    rule that stops the chip list offering dead ends.
 *  - **Included** tags do not narrow it, so a tag you could switch to never disappears while you
 *    look at the current one.
 *  - The **search box** does not narrow it either: chips that shuffle as you type are chips you
 *    cannot aim at.
 *  - A tag you have filtered on is **always present**, even with no recipes left, because otherwise
 *    the only way to undo it would vanish.
 *
 * Counts describe the pool, so excluding "Slow" drops the count of every tag that shared a recipe
 * with it — which is the honest reading of "how many of the recipes I am still considering".
 *
 * Spellings are folded with sameTag, and the label chosen is the first spelling encountered in the
 * name-sorted input, which makes it stable rather than dependent on row order from the database.
 */
export function tagFacets(
  recipes: readonly RecipeSummary[],
  filters: BoardFilters,
): TagFacet[] {
  const counts = new Map<string, TagFacet>();
  for (const recipe of survivingPool(recipes, filters)) {
    for (const tag of recipe.tags) {
      const key = normaliseText(tag);
      if (!key) continue;
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { tag, count: 1 });
    }
  }

  // An active filter stays clickable even when the last recipe carrying it has just left.
  for (const filter of filters.tags) {
    const key = normaliseText(filter.tag);
    if (key && !counts.has(key)) counts.set(key, { tag: filter.tag, count: 0 });
  }

  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Tags matching a filter query, by the same substring rule the recipe search uses. */
export function searchTags(tags: readonly string[], query: string): string[] {
  const needle = normaliseText(query.trim());
  if (!needle) return [...tags];
  return tags.filter((tag) => normaliseText(tag).includes(needle));
}

/**
 * Display order.
 *
 * `rating` puts the best first and the unrated last — an unrated recipe is unknown, not bad, so it
 * belongs below the scored ones but above nothing. Ties break by name so the order is total and a
 * re-render cannot shuffle rows.
 */
export function sortRecipes(recipes: readonly RecipeSummary[], sort: RecipeSort): RecipeSummary[] {
  const copy = [...recipes];
  if (sort === 'newest') {
    copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.mealName.localeCompare(b.mealName));
  } else if (sort === 'rating') {
    copy.sort((a, b) => {
      // Both unrated: name order. One unrated: the rated one wins.
      if (a.rating === null && b.rating === null) return a.mealName.localeCompare(b.mealName);
      if (a.rating === null) return 1;
      if (b.rating === null) return -1;
      return b.rating - a.rating || a.mealName.localeCompare(b.mealName);
    });
  } else {
    copy.sort((a, b) => a.mealName.localeCompare(b.mealName));
  }
  return copy;
}

export function recipeSortKeys(): { id: RecipeSort; label: string }[] {
  return [
    { id: 'name', label: 'A–Z' },
    { id: 'newest', label: 'Newest' },
    { id: 'rating', label: 'Best rated' },
  ];
}

export function ratingFilterKeys(): { id: RatingFilter; label: string }[] {
  return [
    { id: 'any', label: 'Any rating' },
    { id: '4+', label: '4–5 stars' },
    { id: '3+', label: '3+ stars' },
    { id: 'low', label: '1–2 stars' },
    { id: 'unrated', label: 'Unrated' },
  ];
}
