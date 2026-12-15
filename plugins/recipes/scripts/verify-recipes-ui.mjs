/**
 * @file plugins/recipes/scripts/verify-recipes-ui.mjs
 * @stamp 2026-11-30
 * @architectural-role Pure Function — checks the Recipes package's UI seam and its board/format rules
 * @description
 * Two kinds of proof, both runnable in plain Node:
 *
 *  1. **The rules, exercised directly.** `recipeBoard.ts` and `recipeFormat.ts` are pure, so this
 *     loads the real sources (Node 22 strips types) and asserts the behaviours a person would notice:
 *     a search that matches names and tags, tags that include/exclude rather than merely toggle, a tag
 *     list that retires the tags an exclusion removed, a rating filter that treats "unrated" as its
 *     own answer rather than as zero, a "Best rated" order, and a Markdown copy that contains every
 *     ingredient and step exactly once.
 *  2. **The seam, read from source.** A package's UI cannot import core chrome, and this pass moved a
 *     lot of it: the board and the recipe page are two views behind one tab type, the rail is gone,
 *     and a planned meal opens a recipe by id. Those are properties of *which specifier appears in a
 *     file*, which is the direct thing to check — and the only way to catch a reintroduced core
 *     import, since Node cannot load the React tree.
 *
 * `GenerateShoppingListResult` living in core is still asserted here: ShoppingView renders it and is
 * core, and a core module may not import a package's `ui/`, so a second copy here is how the two
 * drift.
 *
 * Run: node plugins/recipes/scripts/verify-recipes-ui.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  cycleTag,
  matchRecipes,
  matchesRating,
  normaliseText,
  ratingFilterKeys,
  recipeSortKeys,
  sameTag,
  searchTags,
  sortRecipes,
  tagFacets,
  tagStateOf,
  withTagState,
} from '../ui/recipeBoard.ts';
import { compactRating, ingredientLine, metaLine, ratingLabel, recipeToMarkdown } from '../ui/recipeFormat.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path) => readFileSync(`${repo}${path}`, 'utf8');

function recipe(over) {
  return {
    recipeId: over.recipeId ?? over.mealName,
    mealName: over.mealName,
    tags: over.tags ?? [],
    prepTime: over.prepTime ?? null,
    cookTime: over.cookTime ?? null,
    servings: over.servings ?? null,
    baseServings: over.baseServings ?? null,
    isFavorite: over.isFavorite ?? false,
    rating: over.rating ?? null,
    createdAt: over.createdAt ?? '2026-01-01',
  };
}

/** A filter set with no constraints, so each test states only what it is actually testing. */
function filters(over = {}) {
  return { query: '', tags: [], favouriteOnly: false, rating: 'any', ...over };
}

const library = [
  recipe({ mealName: 'Chicken Parmigiana', tags: ['Italian', 'Mains'], isFavorite: true, rating: 5, createdAt: '2026-11-02' }),
  recipe({ mealName: 'Pad Thai', tags: ['Thai', 'Mains'], rating: 4, createdAt: '2026-11-20' }),
  recipe({ mealName: 'Pâté de campagne', tags: ['French', 'Starter'], createdAt: '2026-10-01' }),
  recipe({ mealName: 'Quick Miso Soup', tags: ['Japanese', 'Quick'], rating: 2, createdAt: '2026-11-10' }),
  // The case the rating exists for: something the household will not cook again.
  recipe({ mealName: 'Corn Chowder', tags: ['American', 'Soup', 'Slow'], rating: 1, createdAt: '2026-09-01' }),
];

const names = (rows) => rows.map((r) => r.mealName).join(', ');

// --- 1. text matching -------------------------------------------------------------------------
{
  assert(names(matchRecipes(library, filters({ query: 'chicken' }))) === 'Chicken Parmigiana', 'a name search finds the recipe');
  assert(
    matchRecipes(library, filters({ query: 'thai' })).some((r) => r.mealName === 'Pad Thai'),
    'a tag is searchable from the same box as the name',
  );
  assert(matchRecipes(library, filters({ query: 'mains' })).length === 2, 'a tag search matches every recipe carrying it');
  assert(
    matchRecipes(library, filters({ query: 'pate' })).some((r) => r.mealName.startsWith('Pâté')),
    'accents are folded, so a phone keyboard can find an accented name',
  );
  assert(matchRecipes(library, filters({ query: 'parm' })).length === 1, 'a substring matches — "parm" finds Parmigiana');
  assert(matchRecipes(library, filters({ query: '   ' })).length === library.length, 'blank search constrains nothing');
  assert(normaliseText('Crème Brûlée') === 'creme brulee', 'normaliseText folds case and accents');
  assert(sameTag('Mains', 'mains'), 'tag identity ignores case');
}

// --- 2. tags are three-state: off, include, exclude ------------------------------------------
{
  assert(
    matchRecipes(library, filters({ tags: [{ tag: 'mains', state: 'include' }] })).length === 2,
    'an included tag narrows to its recipes',
  );
  assert(
    names(matchRecipes(library, filters({ tags: [
      { tag: 'mains', state: 'include' },
      { tag: 'italian', state: 'include' },
    ] }))) === 'Chicken Parmigiana',
    'two included tags AND — the recipe must carry both',
  );
  assert(
    matchRecipes(library, filters({ tags: [{ tag: 'MAINS', state: 'include' }] })).length === 2,
    'a tag filter is case-insensitive',
  );

  // Exclude: the state a two-way toggle cannot express.
  const notMains = matchRecipes(library, filters({ tags: [{ tag: 'mains', state: 'exclude' }] }));
  assert(notMains.length === 3, 'an excluded tag removes its recipes and leaves the rest');
  assert(notMains.every((r) => !r.tags.includes('Mains')), 'and no recipe carrying it survives the filter');
  assert(
    names(matchRecipes(library, filters({ tags: [
      { tag: 'mains', state: 'include' },
      { tag: 'thai', state: 'exclude' },
    ] }))) === 'Chicken Parmigiana',
    'an include and an exclude compose: mains, but not the Thai one',
  );
  assert(
    matchRecipes(library, filters({ tags: [
      { tag: 'thai', state: 'include' },
      { tag: 'thai', state: 'exclude' },
    ] })).length === 0,
    'requiring something while ruling it out matches nothing, rather than one rule silently winning',
  );

  // The cycle itself, which is what a chip click calls.
  assert(tagStateOf([], 'mains') === 'off', 'an untouched tag is off, not "include"');
  let tags = cycleTag([], 'mains');
  assert(tagStateOf(tags, 'mains') === 'include', 'the first click includes');
  tags = cycleTag(tags, 'MAINS');
  assert(tagStateOf(tags, 'mains') === 'exclude', 'the second click excludes, and is case-insensitive');
  assert(tags.length === 1, 'a tag is replaced as it cycles rather than being held in both states');
  tags = cycleTag(tags, 'mains');
  assert(tags.length === 0 && tagStateOf(tags, 'mains') === 'off', 'the third click clears it');

  // The phone sheet and the active-filter line set a state outright rather than cycling.
  assert(tagStateOf(withTagState([], 'thai', 'exclude'), 'thai') === 'exclude', 'a state can be set outright');
  assert(withTagState([{ tag: 'thai', state: 'include' }], 'thai', 'off').length === 0, 'and cleared outright');
}

// --- 3. favourites are a separate question from rating ---------------------------------------
{
  const fav = matchRecipes(library, filters({ favouriteOnly: true }));
  assert(fav.length === 1 && fav[0].mealName === 'Chicken Parmigiana', 'favourites-only filters to the hearted rows');
  assert(
    matchRecipes(library, filters({ favouriteOnly: true, query: 'thai' })).length === 0,
    'and composes with the text search rather than replacing it',
  );
  // A highly rated recipe need not be a favourite, and a favourite need not be rated. Neither implies
  // the other, which is why they are two columns and two controls.
  assert(
    matchRecipes(library, filters({ rating: '4+' })).some((r) => !r.isFavorite),
    'a well-rated recipe is not automatically a favourite',
  );
}

// --- 4. rating filters: unrated is its own answer, never zero --------------------------------
{
  assert(matchRecipes(library, filters({ rating: 'any' })).length === library.length, 'any rating constrains nothing');
  assert(
    names(matchRecipes(library, filters({ rating: '4+' }))) === 'Chicken Parmigiana, Pad Thai',
    '4+ keeps only the top scores',
  );
  assert(
    names(matchRecipes(library, filters({ rating: '3+' }))) === 'Chicken Parmigiana, Pad Thai',
    '3+ keeps scores of three and above',
  );
  // The question the rating exists for.
  assert(names(matchRecipes(library, filters({ rating: 'low' }))) === 'Quick Miso Soup, Corn Chowder', '1-2 stars finds the ones the household did not like');
  assert(
    matchRecipes(library, filters({ rating: '4+' })).every((r) => r.rating !== null),
    'an unrated recipe is excluded by a rating filter rather than treated as the worst score',
  );
  assert(
    names(matchRecipes(library, filters({ rating: 'unrated' }))) === 'Pâté de campagne',
    'and "Unrated" finds the ones nobody has judged, on purpose',
  );
  assert(matchesRating({ rating: null }, 'any'), 'null passes "any"');
  assert(!matchesRating({ rating: null }, '3+') && !matchesRating({ rating: null }, 'low'), 'null passes neither a low nor a high band');
  assert(ratingFilterKeys().map((k) => k.id).join() === 'any,4+,3+,low,unrated', 'the board offers exactly these bands');
}

// --- 5. tag facets, including the rule that an exclusion retires dead tags --------------------
{
  const all = tagFacets(library, filters());
  assert(all.find((f) => sameTag(f.tag, 'mains'))?.count === 2, 'a tag facet counts the recipes carrying it');
  assert(all.length === 10, 'every distinct tag appears once, however it is spelled');
  assert(all[0].count === 2, 'facets are most-used first');

  // A count that shrank while typing would make the chips useless for deciding what to click next.
  assert(
    tagFacets(library, filters({ query: 'pad' })).length === all.length,
    'facet counts ignore the search box, so the chips do not move while you type',
  );

  // Excluding "Slow" removes Corn Chowder; the tags only it carried are then dead ends and go.
  const withoutSlow = matchRecipes(library, filters({ tags: [{ tag: 'slow', state: 'exclude' }] }));
  const slowFacets = tagFacets(library, filters({ tags: [{ tag: 'slow', state: 'exclude' }] })).map((f) => f.tag);
  assert(names(withoutSlow).includes('Corn Chowder') === false, 'excluding Slow removes the recipe');
  assert(
    !slowFacets.some((t) => sameTag(t, 'soup')) && !slowFacets.some((t) => sameTag(t, 'american')),
    'and the tags only that recipe carried are retired from the list',
  );
  assert(
    slowFacets.some((t) => sameTag(t, 'mains')) && slowFacets.some((t) => sameTag(t, 'quick')),
    'while tags other recipes still carry stay',
  );
  assert(
    slowFacets.some((t) => sameTag(t, 'slow')),
    'and the excluded tag itself stays clickable — otherwise it could not be undone',
  );
  assert(
    tagFacets(library, filters({ tags: [{ tag: 'slow', state: 'exclude' }] })).find((f) => sameTag(f.tag, 'slow'))?.count === 0,
    'its count is honestly zero',
  );

  // An include does not hide the tags it is filtering, or you could never switch to another one.
  const included = tagFacets(library, filters({ tags: [{ tag: 'mains', state: 'include' }] })).map((f) => f.tag);
  assert(
    included.some((t) => sameTag(t, 'thai')) && included.some((t) => sameTag(t, 'italian')),
    'including a tag does not narrow the tag list to that tag',
  );

  // The rating filter is subtractive in the same way as an exclusion.
  const topOnly = tagFacets(library, filters({ rating: '4+' })).map((f) => f.tag);
  assert(
    !topOnly.some((t) => sameTag(t, 'slow')) && !topOnly.some((t) => sameTag(t, 'soup')),
    'a rating filter also retires the tags of the recipes it removed',
  );
}

// --- 6. tag search in the picker --------------------------------------------------------------
{
  const tags = tagFacets(library, filters()).map((f) => f.tag);
  assert(searchTags(tags, '').length === tags.length, 'an empty tag search keeps every tag');
  assert(searchTags(tags, 'main').join() === 'Mains', 'the tag picker matches on a substring');
  assert(searchTags(tags, 'zzz').length === 0, 'and can match nothing');
}

// --- 7. sort ----------------------------------------------------------------------------------
{
  assert(sortRecipes(library, 'name')[0].mealName === 'Chicken Parmigiana', 'A–Z is the default order');
  assert(sortRecipes(library, 'newest')[0].mealName === 'Pad Thai', 'Newest is the most recently added recipe first');
  assert(
    names(sortRecipes(library, 'rating')).startsWith('Chicken Parmigiana, Pad Thai'),
    'Best rated puts the highest score first',
  );
  const rated = sortRecipes(library, 'rating');
  assert(rated[rated.length - 1].rating === null, 'and leaves the unrated at the end — unknown is not bad, but it is not scored either');
  assert(recipeSortKeys().map((k) => k.id).join() === 'name,newest,rating', 'the board offers exactly these three orders');

  // Sorting must not mutate the caller's array — the view sorts a filtered copy on every render.
  const original = [...library];
  sortRecipes(library, 'rating');
  assert(library.join() === original.join(), 'sorting leaves the loaded list untouched');
}

// --- 8. rating labels -------------------------------------------------------------------------
{
  assert(ratingLabel(null) === 'Unrated', 'an unrated recipe says so rather than showing zero stars');
  assert(ratingLabel(1) === '1 star', 'one star is singular');
  assert(ratingLabel(4) === '4 stars', 'and the rest are plural');
  // The compact form is for a row with no space for five glyphs. It is a display, never a control,
  // so it only has to be readable — and an unrated recipe keeps the word, because "0★" would read
  // as a score of zero rather than as no score.
  assert(compactRating(3) === '3★', 'a constrained row reads "3★" rather than five glyphs');
  assert(compactRating(1) === '1★', 'and that holds at the bottom of the scale');
  assert(compactRating(null) === 'Unrated', 'while an unrated recipe still says so in words — "0★" would read as a score');
}

// --- 9. formatting ----------------------------------------------------------------------------
{
  const detail = {
    found: true,
    recipeId: 'r1',
    mealName: 'Chicken Parmigiana',
    ingredients: [
      { raw: '4 chicken thighs', amount: 4, unit: null, item: 'chicken thighs', modifier: null, scalable: true },
      { raw: 'garlic, peeled', amount: 2, unit: 'cloves', item: 'garlic', modifier: 'peeled', scalable: true },
      { raw: 'a handful of basil', amount: null, unit: null, item: 'a handful of basil', modifier: null, scalable: false },
    ],
    instructions: [
      'Heat the oven.',
      { section: 'Fry', steps: ['Sear the chicken.', 'Rest it.'] },
      'Serve.',
    ],
    tags: ['Italian', 'Mains'],
    prepTime: '20 min',
    cookTime: '35 min',
    servings: '4',
    baseServings: 4,
    isFavorite: false,
    rating: 5,
    sourceUrl: 'https://example.com/parm',
  };

  assert(metaLine(detail) === 'prep 20 min · cook 35 min · serves 4', 'the meta line reads as one sentence');
  assert(
    metaLine({ ...detail, prepTime: null, cookTime: null, servings: null }) === '',
    'a recipe with no times has no meta line rather than a line of blanks',
  );
  assert(ingredientLine(detail.ingredients[1]) === '2 cloves garlic, peeled', 'an ingredient keeps its modifier');
  assert(ingredientLine(detail.ingredients[2]) === 'a handful of basil', 'an unstructured line renders as itself');

  const markdown = recipeToMarkdown(detail);
  assert(markdown.startsWith('# Chicken Parmigiana'), 'the copy starts with the name');
  for (const line of ['4 chicken thighs', '2 cloves garlic, peeled', 'a handful of basil']) {
    assert(markdown.includes(line), `the copy contains "${line}"`);
  }
  assert(markdown.includes('### Fry'), 'instruction groups keep their heading');
  assert(markdown.includes('1. Heat the oven.'), 'a loose step before a group stays before it');
  assert(markdown.includes('1. Serve.'), 'a loose step after a group starts its own list at 1');
  assert(
    markdown.indexOf('Heat the oven.') < markdown.indexOf('### Fry') &&
      markdown.indexOf('### Fry') < markdown.indexOf('Serve.'),
    'the order of the instructions array is preserved',
  );
  assert(markdown.split('4 chicken thighs').length === 2, 'no ingredient is written twice');
  assert(markdown.includes('https://example.com/parm'), 'the source is carried into the copy');

  const empty = recipeToMarkdown({ ...detail, ingredients: [], instructions: [], tags: [], sourceUrl: null });
  assert(
    empty.includes('_No ingredients recorded._') && empty.includes('_No instructions recorded._'),
    'an empty recipe says so instead of rendering nothing',
  );
}

// --- 10. the shared shape lives in core --------------------------------------------------------
{
  assert(
    /export interface GenerateShoppingListResult/.test(read('frontend/src/api/types/lists.ts')),
    'GenerateShoppingListResult is declared in core, where ShoppingView can reach it',
  );
  assert(
    !/export interface GenerateShoppingListResult/.test(read('plugins/recipes/ui/api-types.ts')),
    'and not duplicated in the package, so the two cannot drift',
  );
  assert(
    /GenerateShoppingListResult \} from '@dibbler\/frontend\/api\/types'/.test(read('plugins/recipes/ui/MealPlanView.tsx')),
    'the meal plan view imports it through the seam',
  );
}

// --- 11. the board and the recipe page are one tab type, and the rail is gone -----------------
{
  const registry = read('plugins/recipes/ui/registry.ts');
  assert(/views: \{ recipes: RecipesView, mealplan: MealPlanView \}/.test(registry), 'the package still declares both views');
  assert(!/rails/.test(registry), 'and declares no rail: the board replaced the sidebar browser');
}

// --- 12. Shopping asks the catalogue before calling this package's tool ---------------------
{
  const shopping = read('frontend/src/views/ShoppingView.tsx');
  assert(
    /plugins: readonly PluginMenuItem\[\]/.test(shopping),
    'ShoppingView requires the catalogue rather than defaulting it, so a missing prop is a compile error',
  );
  assert(
    /mealPlanEnabled/.test(shopping) && /plugin\.enabled/.test(shopping),
    'the generate button is gated on whether the owning package loaded',
  );
}

// --- 13. the plan links inward by id, and shows the recipe's rating ----------------------------
{
  const mealPlan = read('plugins/recipes/ui/MealPlanView.tsx');
  const dispatcher = read('plugins/recipes/ui/RecipesView.tsx');
  const recipeView = read('plugins/recipes/ui/RecipeView.tsx');
  const landing = read('plugins/recipes/ui/RecipesLanding.tsx');
  const app = read('frontend/src/App.tsx');

  assert(
    /onOpenView\?\.\('recipes', \{ target: entry\.recipeId, title: entry\.mealName \}\)/.test(mealPlan),
    'clicking a planned meal opens a Recipes tab for that recipe id',
  );
  assert(!/selectRecipe|selection/.test(mealPlan), 'and no longer goes through a package-level selection store');
  assert(!/sourceUrl/.test(mealPlan) && !/<a\s/.test(mealPlan), 'the meal plan still carries no outbound link and renders no anchors');
  assert(
    /<RatingStars value=\{entry\.rating\}/.test(mealPlan),
    'a planned meal shows the recipe’s rating, which is the reason to have one',
  );
  assert(
    !/update_recipe/.test(mealPlan),
    'but never writes it: a meal is not rated, the dish is',
  );

  assert(
    /<RecipeView[\s\S]*recipeId=\{initialTarget\}/.test(dispatcher) &&
      /onOpenView\?\.\('recipes', \{ target: recipe\.recipeId, title: recipe\.mealName \}\)/.test(dispatcher),
    'the view dispatches on the tab target, and the board opens a recipe by id',
  );
  assert(
    /get_recipe', \{ recipe_id: recipeId \}/.test(recipeView) && /scale_recipe', \{ recipe_id: recipeId \}/.test(recipeView),
    'the recipe page loads and scales by id, so a rename cannot break an open tab',
  );
  assert(
    /View original page/.test(recipeView) && /detail\.sourceUrl/.test(recipeView),
    'the recipe detail is still the one place the original page is linked',
  );
  assert(
    /initialTarget=\{tab\.target\}/.test(app) && /onTitleChange=\{\(title: string\) => updateTab/.test(app),
    'the shell hands the tab target and a title callback to the view',
  );
  assert(
    /onOpen=\{\(recipe: RecipeRef\) =>/.test(dispatcher) && /onClick=\{\(\) => onOpen\(recipe\)\}/.test(landing),
    'a card click asks the shell to open the recipe rather than navigating in place',
  );
  assert(
    /ratingFilterKeys\(\)/.test(landing) && /setRecipeRating/.test(landing),
    'the board offers a rating filter and can score a recipe in place',
  );
}

// --- 14. tab identity: (type, target), not type alone -----------------------------------------
// The rule itself is exercised in frontend/scripts/verify-tab-identity.mjs, which loads the real
// module. Here the property to check is that the Recipes view is wired to it and that nothing has
// reintroduced a type-only lookup in the tab owner.
{
  const identity = read('frontend/src/lib/tabIdentity.ts');
  const tabs = read('frontend/src/hooks/useTabs.ts');
  assert(/export function findViewTab/.test(identity), 'the identity module exposes a (type, target) lookup');
  assert(
    /viewKey\(type, target\)/.test(identity),
    'a targetless lookup only matches a targetless tab, so the board and a recipe are different tabs',
  );
  assert(/export function planSummon/.test(identity), 'the open-or-focus decision is a pure function');
  assert(/isClaimable\(active\)/.test(identity), 'and it claims only a landing tab — which is why a card click opens a new tab');
  assert(
    /opts\?\.target/.test(tabs) && /planSummon\(/.test(tabs) && /evictOldest\(/.test(tabs),
    'useTabs.summon takes a target, delegates the decision, and still applies the LRU cap',
  );
  assert(!/find\(\(t\) => t\.type === type\)/.test(tabs), 'the singleton-only lookup is gone from the owner');
}

// --- 14b. the edit sheet opens where the button is -------------------------------------------
// The bug this exists for: the Edit button sat in the actions row near the top, and the sheet it
// opened rendered AFTER the whole ingredients list and every instruction. On a real recipe that put
// the form thousands of pixels below the fold, so pressing Edit looked like nothing happening. A
// screenshot would not catch it (the sheet is in the DOM and styled); the ORDER in the returned tree
// is the thing, and that is what this asserts.
{
  const view = read('plugins/recipes/ui/RecipeView.tsx');
  const actions = view.indexOf('<div className="recipe-actions">');
  const sheet = view.indexOf('className="version-sheet recipe-edit-sheet"');
  const ingredients = view.indexOf('<h3>Ingredients</h3>');
  assert(actions !== -1 && sheet !== -1 && ingredients !== -1, 'the recipe page has an actions row, an edit sheet and an ingredients list');
  assert(actions < sheet, 'the edit sheet is rendered after the button that opens it, not somewhere else');
  assert(sheet < ingredients, 'and BEFORE the ingredients, so it appears where the button is rather than below the recipe');
  assert(
    /editSheetRef\.current\?\.scrollIntoView/.test(view),
    'opening it scrolls it into view, because the person may be scrolled far down when they press Edit',
  );
  assert(
    /import '\.\/recipeSheets\.css'/.test(view) && /import '\.\/recipeSheets\.css'/.test(read('plugins/recipes/ui/VersionView.tsx')),
    'both views import the shared sheet stylesheet, so neither is styled by the accident of the other being in the bundle',
  );
}

// --- 14c. a version row always opens, because the actions live inside it --------------------
// The bug: the row's disclosure was gated on `parentVersionId !== null`, and the actions (Make
// current / Open / Branch) were rendered inside that disclosure. Every version written by
// update_recipe had a null parent, so no row opened and none of those actions could be reached —
// which is exactly how "I don't see how to set one as current" happened.
{
  const list = read('plugins/recipes/ui/VersionList.tsx');
  assert(
    !/disabled=\{!canCompare\}/.test(list) && !/onClick=\{\(\) => canCompare && onToggle/.test(list),
    'a version row is never disabled on account of having no parent',
  );
  assert(
    /hasParent \? 'changes ›' : 'open ›'/.test(list),
    'a parentless version says "open" rather than offering a diff it cannot show',
  );
  assert(
    /Nothing to compare against/.test(list),
    'and opening one explains why, instead of an error or a spinner',
  );
  // The actions must not be gated on the diff existing.
  const body = list.slice(list.indexOf('{isOpen && ('));
  assert(
    /Make current/.test(body) && /onPromote\(version\)/.test(body),
    'the actions stay in the opened body, not behind the diff',
  );
  assert(
    read('plugins/recipes/src/updateRecipeTool.ts').includes('parentVersionId: before?.current_version_id ?? null'),
    'and an edit records the version it replaced as its parent, which is what the diff compares against',
  );
}

// --- 14d. the version note is findable, and editable ----------------------------------------
// Two problems this catches. The edit form's note field sat BELOW two eight-row textareas, so it was
// below the fold of the form itself — the fifth field of six. And notes were write-once: no tool could
// change one, so every backfilled version was stuck saying "Created before versions existed".
{
  const view = read('plugins/recipes/ui/RecipeView.tsx');
  const noteAt = view.indexOf('Why this version?');
  const ingredientsAt = view.indexOf('Ingredients (one per line)');
  assert(noteAt !== -1, 'the edit form asks why the version exists');
  assert(
    noteAt < ingredientsAt,
    'and asks before the ingredient editor, not after two eight-row textareas where nobody scrolls',
  );
  assert(
    /update_recipe_version/.test(read('plugins/recipes/ui/VersionView.tsx')),
    'a version page can amend its own note',
  );
  assert(
    /onEditNote/.test(read('plugins/recipes/ui/VersionList.tsx')) &&
      /update_recipe_version/.test(read('plugins/recipes/ui/recipeVersionPanels.tsx')),
    'and a version row can add one without opening the version',
  );
  assert(
    /no note yet/.test(read('plugins/recipes/ui/VersionList.tsx')),
    'a row without a note says so, rather than hiding that it has none',
  );
  assert(
    /versionNote\b/.test(read('plugins/recipes/src/updateRecipeVersionTool.ts')) === false &&
      /snapshot/.test(read('plugins/recipes/src/updateRecipeVersionTool.ts')),
    'the note tool documents that it cannot touch the frozen snapshot',
  );
}

// --- 14e. the page reads recipe, then Made, then Versions -------------------------------------
// Made is about the recipe as it stands; Versions is what you consult to cook it differently. On a
// phone the first of those is the one you scroll to, so it comes first.
{
  const view = read('plugins/recipes/ui/RecipeView.tsx');
  const made = view.indexOf('<RecipeBatchesPanel');
  const versions = view.indexOf('<RecipeVersionsPanel');
  const instructions = view.indexOf('<h3>Instructions</h3>');
  assert(made !== -1 && versions !== -1, 'the recipe page has both a Made and a Versions section');
  assert(instructions < made, 'Made comes after the recipe itself');
  assert(made < versions, 'and Versions comes last, below Made');
}

// --- 15. deleted files stay deleted ----------------------------------------------------------
{
  let vanished = 0;
  for (const path of ['plugins/recipes/ui/RecipesRail.tsx', 'plugins/recipes/ui/selection.ts', 'plugins/recipes/ui/RecipesView.css']) {
    try {
      read(path);
    } catch {
      vanished += 1;
    }
  }
  assert(vanished === 3, 'the rail, the selection store and the old view stylesheet are gone');
  assert(
    !/sidebar-fit-content/.test(read('frontend/src/components/sidebar/Sidebar.tsx')) &&
      !/sidebar-fit-content/.test(read('frontend/src/components/sidebar/Sidebar.css')),
    'and nothing still asks the sidebar to size itself to recipe names',
  );
}

if (process.exitCode) {
  console.error('\nrecipes UI verification FAILED');
  process.exit(1);
}
console.log('\nrecipes UI verification passed');
