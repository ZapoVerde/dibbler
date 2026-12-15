/**
 * @file plugins/recipes/ui/RecipesLanding.tsx
 * @stamp 2026-11-30
 * @architectural-role Stateful Owner — owns the recipe library, the board's search/tag/sort state, and the import draft
 * @description
 * The Recipes tab with no target: the workspace's recipe library as a board of cards, searchable by
 * name and tag, filterable by tag and favourite, and sortable. Clicking a card asks the shell to
 * open that recipe in its own tab, so this page stays behind it — that is why a card does not
 * navigate in place.
 *
 * The filtering, tag counts and ordering all live in recipeBoard.ts; this file is the loaded list,
 * the four pieces of UI state (query, selected tags, favourites-only, sort), the import dialog and
 * the render tree. Keeping the derivation out means the board's rules are checkable in Node, and it
 * keeps the view from growing a second, slower copy of "does this match".
 *
 * The tag picker has two shapes from one component: inline chips on a wide screen, and a sheet with
 * a search box on a phone. The breakpoint comes from `useWideMenuLayout`, the same media query the
 * app menu uses, so the two cannot disagree about where "wide" starts. Tag counts describe the library
 * rather than the current query — a chip whose number shrank as you typed would be useless for
 * deciding what to click next — which is why `tagFacets` takes only the favourite filter.
 *
 * @api-declaration
 * RecipesLanding — props: apiKey, `active` (whether its tab is visible, which triggers a re-read on
 * return) and `onOpen(recipe)` which opens the recipe in its own tab.
 *
 * @contract
 *   assertions:
 *     purity:          impure (loads, imports and favourites through api/client)
 *     state_ownership: [loaded recipe summaries, query text, selected tags, favourites-only, sort, tag-picker open state, tag-picker query, import dialog/draft/in-flight, loading/error]
 *     external_io:     [api/client]
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, callTool } from '@dibbler/frontend/api/client';
import type { ImportRecipeResult, RecipeSummary, UpdateRecipeResult } from './api-types';
import { Button, Chip, EmptyState, Input, Modal, Page } from '@dibbler/frontend/ui';
import { useWideMenuLayout } from '@dibbler/frontend/hooks/useWideMenuLayout';
import {
  cycleTag,
  matchRecipes,
  ratingFilterKeys,
  recipeSortKeys,
  sameTag,
  searchTags,
  sortRecipes,
  tagFacets,
  tagStateOf,
  withTagState,
  type BoardFilters,
  type RatingFilter,
  type RecipeSort,
  type TagFilter,
  type TagState,
} from './recipeBoard';
import RatingStars from './RatingStars';
import './RecipesLanding.css';

/** The two fields opening a recipe needs. A card has them; so does an import result, which is why
 *  the props are this narrow rather than a whole summary. */
export interface RecipeRef {
  recipeId: string;
  mealName: string;
}

interface RecipesLandingProps {
  apiKey: string | null;
  /** True while this board's tab is the visible one. Coming back to it re-reads the library, because
   *  another recipe tab may have edited, deleted or imported a recipe while it was hidden — and every
   *  tab stays mounted, so without this the board would show a recipe that is gone. */
  active?: boolean;
  /** Open one recipe in its own tab. The shell decides whether that tab already exists. */
  onOpen: (recipe: RecipeRef) => void;
}

export default function RecipesLanding({ apiKey, active = true, onOpen }: RecipesLandingProps) {
  const wide = useWideMenuLayout();
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  // One list of tag filters, each either include or exclude; a tag with no entry is off. Keeping
  // them in one list rather than two ("selected" and "excluded") is what makes a tag unable to be
  // both at once, and it means the cycling order is a property of one function.
  const [tagFilters, setTagFilters] = useState<TagFilter[]>([]);
  const [favouriteOnly, setFavouriteOnly] = useState(false);
  const [rating, setRating] = useState<RatingFilter>('any');
  const [sort, setSort] = useState<RecipeSort>('name');

  const [tagSheetOpen, setTagSheetOpen] = useState(false);
  const [tagQuery, setTagQuery] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  async function reload() {
    try {
      setRecipes(await callTool<RecipeSummary[]>('get_recipes', {}, apiKey));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load recipes');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  // Re-read when this board becomes visible again. Deletion and rename happen in other tabs, and the
  // first paint after coming back is exactly when a stale row would be noticed. The initial mount is
  // skipped because the effect above has already loaded; this only fires on a hidden → visible flip.
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    if (active) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // The star and the stars are both tiny writes, so the row is patched in place and reverted if the
  // server refuses — re-fetching the whole library to change one value would throw away the scroll
  // position and the query for no benefit. The server stays the authority: a failure puts the old
  // value back and says why.
  async function toggleFavourite(recipe: RecipeSummary) {
    const next = !recipe.isFavorite;
    setRecipes((rows) => rows.map((r) => (r.recipeId === recipe.recipeId ? { ...r, isFavorite: next } : r)));
    try {
      const result = await callTool<UpdateRecipeResult>(
        'update_recipe',
        { recipe_id: recipe.recipeId, isFavorite: next },
        apiKey,
      );
      if (!result.found) throw new Error('recipe no longer exists');
      setError(null);
    } catch (err) {
      setRecipes((rows) =>
        rows.map((r) => (r.recipeId === recipe.recipeId ? { ...r, isFavorite: recipe.isFavorite } : r)),
      );
      setError(err instanceof ApiError ? err.message : 'failed to update recipe');
    }
  }

  // Rating is the same shape of write as the star, and the same bargain: patch the row, revert on
  // failure. `null` is a real value here (clear the score), so it is sent as-is rather than omitted.
  async function setRecipeRating(recipe: RecipeSummary, next: number | null) {
    const previous = recipe.rating;
    setRecipes((rows) => rows.map((r) => (r.recipeId === recipe.recipeId ? { ...r, rating: next } : r)));
    try {
      const result = await callTool<UpdateRecipeResult>(
        'update_recipe',
        { recipe_id: recipe.recipeId, rating: next },
        apiKey,
      );
      if (!result.found) throw new Error('recipe no longer exists');
      setError(null);
    } catch (err) {
      setRecipes((rows) => rows.map((r) => (r.recipeId === recipe.recipeId ? { ...r, rating: previous } : r)));
      setError(err instanceof ApiError ? err.message : 'failed to rate recipe');
    }
  }

  // A chip click walks the tag round its three states. The exclude step is not a shift-click or a
  // right-click: on a phone there is no second button, and a hidden gesture is a feature nobody
  // finds. On a wide screen the chip's title says what the next click does.
  function cycleTagState(tag: string) {
    setTagFilters((filters) => cycleTag(filters, tag));
  }

  function setTagState(tag: string, state: TagState) {
    setTagFilters((filters) => withTagState(filters, tag, state));
  }

  function clearFilters() {
    setQuery('');
    setTagFilters([]);
    setFavouriteOnly(false);
    setRating('any');
  }

  async function importRecipe() {
    const url = importUrl.trim();
    const text = importText.trim();
    if ((!url && !text) || importing) return;
    setImporting(true);
    setError(null);
    try {
      const result = await callTool<ImportRecipeResult>(
        'import_recipe',
        url ? { url } : { raw_text: text },
        apiKey,
      );
      setImportOpen(false);
      setImportUrl('');
      setImportText('');
      await reload();
      // The row is in the list by now, and opening it by id (with the name as the tab label) means
      // the strip reads the recipe rather than a second "Recipes".
      onOpen({ recipeId: result.recipeId, mealName: result.mealName });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to import recipe');
    } finally {
      setImporting(false);
    }
  }

  const filters: BoardFilters = useMemo(
    () => ({ query, tags: tagFilters, favouriteOnly, rating }),
    [query, tagFilters, favouriteOnly, rating],
  );
  // The tag list and the result list are built from the same filters but do NOT narrow the same way:
  // tagFacets keeps the tags an include would hide and drops the ones an exclusion removed. That is
  // the whole reason it takes the filters rather than a recipe list.
  const facets = useMemo(() => tagFacets(recipes, filters), [recipes, filters]);
  const filtered = useMemo(() => sortRecipes(matchRecipes(recipes, filters), sort), [recipes, filters, sort]);
  const includedTags = tagFilters.filter((f) => f.state === 'include');
  const excludedTags = tagFilters.filter((f) => f.state === 'exclude');
  const hasFilters = query.trim() !== '' || tagFilters.length > 0 || favouriteOnly || rating !== 'any';

  const facetCount = (tag: string) => facets.find((f) => sameTag(f.tag, tag))?.count ?? 0;

  /** What the next click on this chip will do, as a tooltip. The chip itself shows the current state,
   *  which on a phone is the only thing that can be shown. */
  function nextStateTitle(tag: string): string {
    const state = tagStateOf(tagFilters, tag);
    if (state === 'off') return `Include ${tag} — click again to exclude it`;
    if (state === 'include') return `${tag} is included — click to exclude it instead`;
    return `${tag} is excluded — click to clear the filter`;
  }

  const inlineTagChips = (tags: string[]) =>
    tags.map((tag) => {
      const state = tagStateOf(tagFilters, tag);
      return (
        <Chip
          key={tag}
          selected={state === 'include'}
          excluded={state === 'exclude'}
          onClick={() => cycleTagState(tag)}
          title={nextStateTitle(tag)}
          aria-label={`${tag}, ${state === 'off' ? 'not filtered' : state === 'include' ? 'included' : 'excluded'}`}
          aria-pressed={state !== 'off'}
        >
          {state === 'exclude' && <span aria-hidden="true">−</span>}
          {tag}
          <span className="recipe-tag-count">{facetCount(tag)}</span>
        </Chip>
      );
    });

  /** The active-filter line: what is being required and what is being ruled out, each chip removable
   *  in one click. This is the only place the two kinds of filter are named in words, which is what
   *  keeps a coloured chip from having to explain itself. */
  const activeFilterLine = (tagFilters.length > 0 || excludedTags.length > 0) && (
    <div className="recipes-active-filters">
      {includedTags.map((f) => (
        <button
          key={`in-${f.tag}`}
          type="button"
          className="recipes-active-chip is-include"
          title={`Stop requiring ${f.tag}`}
          onClick={() => setTagState(f.tag, 'off')}
        >
          {f.tag} <span aria-hidden="true">×</span>
        </button>
      ))}
      {excludedTags.map((f) => (
        <button
          key={`ex-${f.tag}`}
          type="button"
          className="recipes-active-chip is-exclude"
          title={`Stop excluding ${f.tag}`}
          onClick={() => setTagState(f.tag, 'off')}
        >
          not {f.tag} <span aria-hidden="true">×</span>
        </button>
      ))}
      <button type="button" className="recipes-clear" onClick={() => setTagFilters([])}>
        clear tags
      </button>
    </div>
  );

  return (
    <Page width="wide" className="recipes-board">
      <div className="recipes-board-head">
        <h2 className="recipes-board-title">Recipes</h2>
        <Button variant="create" onClick={() => setImportOpen(true)}>
          + Import
        </Button>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="recipes-board-controls">
        <Input
          className="recipes-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search recipes…"
          aria-label="Search recipes"
        />

        {wide ? (
          facets.length > 0 && (
            <div className="recipes-tag-row" role="group" aria-label="Filter by tag">
              {inlineTagChips(facets.map((f) => f.tag))}
            </div>
          )
        ) : (
          <Button
            variant="quiet"
            className="recipes-tags-toggle"
            onClick={() => setTagSheetOpen(true)}
            disabled={facets.length === 0}
          >
            Tags ({facets.length}){tagFilters.length > 0 ? ` · ${tagFilters.length} set` : ''}
          </Button>
        )}

        <Chip selected={favouriteOnly} onClick={() => setFavouriteOnly((v) => !v)} title="Saved-for-later recipes only">
          ♥ Favourites
        </Chip>
      </div>

      {activeFilterLine}

      <div className="recipes-board-status">
        <span>
          {filtered.length === recipes.length
            ? `${recipes.length} ${recipes.length === 1 ? 'recipe' : 'recipes'}`
            : `${filtered.length} of ${recipes.length}`}
        </span>
        {hasFilters && (
          <button type="button" className="recipes-clear" onClick={clearFilters}>
            Clear filters
          </button>
        )}
        <label className="recipes-rating-filter">
          <span className="recipes-sort-label">Rating</span>
          <select value={rating} onChange={(e) => setRating(e.target.value as RatingFilter)}>
            {ratingFilterKeys().map((key) => (
              <option key={key.id} value={key.id}>
                {key.label}
              </option>
            ))}
          </select>
        </label>
        <label className="recipes-sort">
          <span className="recipes-sort-label">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as RecipeSort)}>
            {recipeSortKeys().map((key) => (
              <option key={key.id} value={key.id}>
                {key.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && recipes.length === 0 && <EmptyState>Loading…</EmptyState>}

      {!loading && recipes.length === 0 && (
        <EmptyState>
          No recipes yet. Import one from a URL or paste the text of a recipe you already have.
        </EmptyState>
      )}

      {!loading && recipes.length > 0 && filtered.length === 0 && (
        <EmptyState>No recipes match. Try a different search, or clear the filters.</EmptyState>
      )}

      {filtered.length > 0 && (
        <ul className="recipe-card-grid">
          {filtered.map((recipe) => (
            <li key={recipe.recipeId} className="recipe-card">
              <div className="recipe-card-top">
                <button
                  type="button"
                  className="recipe-card-title"
                  onClick={() => onOpen(recipe)}
                  title={`Open ${recipe.mealName}`}
                >
                  {recipe.mealName}
                </button>
                {/* Two controls, two questions: the heart is "keep this handy", the stars are "how
                    good was it". Neither is derived from the other. */}
                <button
                  type="button"
                  className={`recipe-card-star${recipe.isFavorite ? ' is-on' : ''}`}
                  aria-pressed={recipe.isFavorite}
                  title={recipe.isFavorite ? 'Remove from favourites' : 'Add to favourites'}
                  onClick={() => toggleFavourite(recipe)}
                >
                  {recipe.isFavorite ? '♥' : '♡'}
                </button>
              </div>

              <div className="recipe-card-rating">
                <RatingStars value={recipe.rating} size={0.95} onChange={(next) => setRecipeRating(recipe, next)} />
                {recipe.rating === null && <span className="recipe-card-unrated">unrated</span>}
              </div>

              <div className="recipe-card-meta">
                {[recipe.prepTime && `prep ${recipe.prepTime}`, recipe.cookTime && `cook ${recipe.cookTime}`]
                  .filter(Boolean)
                  .join(' · ') || 'no times recorded'}
              </div>

              {recipe.tags.length > 0 && (
                <div className="recipe-card-tags">
                  {recipe.tags.map((tag) => {
                    const state = tagStateOf(tagFilters, tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`recipe-card-tag${state === 'include' ? ' is-on' : ''}${state === 'exclude' ? ' is-excluded' : ''}`}
                        onClick={() => cycleTagState(tag)}
                        title={nextStateTitle(tag)}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {!wide && tagSheetOpen && (
        <Modal className="recipes-tag-sheet" onBackdropClick={() => setTagSheetOpen(false)}>
          <div className="recipes-tag-sheet-head">
            <strong>Tags</strong>
            <Button variant="quiet" size="sm" onClick={() => setTagSheetOpen(false)}>
              Done
            </Button>
          </div>
          <Input
            type="search"
            value={tagQuery}
            onChange={(e) => setTagQuery(e.target.value)}
            placeholder="Find a tag…"
            aria-label="Find a tag"
          />
          <div className="recipes-tag-sheet-list">
            {searchTags(facets.map((f) => f.tag), tagQuery).map((tag) => {
              const state = tagStateOf(tagFilters, tag);
              return (
                <div key={tag} className="recipes-tag-sheet-row">
                  <span className="recipes-tag-sheet-name" title={tag}>
                    {tag}
                    <span className="recipes-tag-count">{facetCount(tag)}</span>
                  </span>
                  {/* Three states, three controls — a phone has no tooltip to explain a cycle, so
                      here the choice is explicit: require, rule out, or neither. */}
                  <div className="recipes-tag-sheet-states" role="group" aria-label={`${tag} filter`}>
                    <button
                      type="button"
                      className={`recipes-tag-state is-include${state === 'include' ? ' is-on' : ''}`}
                      aria-pressed={state === 'include'}
                      onClick={() => setTagState(tag, state === 'include' ? 'off' : 'include')}
                    >
                      include
                    </button>
                    <button
                      type="button"
                      className={`recipes-tag-state is-exclude${state === 'exclude' ? ' is-on' : ''}`}
                      aria-pressed={state === 'exclude'}
                      onClick={() => setTagState(tag, state === 'exclude' ? 'off' : 'exclude')}
                    >
                      exclude
                    </button>
                  </div>
                </div>
              );
            })}
            {searchTags(facets.map((f) => f.tag), tagQuery).length === 0 && (
              <div className="recipes-tag-sheet-empty">No tags match.</div>
            )}
          </div>
          {tagFilters.length > 0 && (
            <Button variant="quiet" size="sm" onClick={() => setTagFilters([])}>
              Clear {tagFilters.length} tag {tagFilters.length === 1 ? 'filter' : 'filters'}
            </Button>
          )}
        </Modal>
      )}

      {importOpen && (
        <Modal className="recipes-import" onBackdropClick={() => !importing && setImportOpen(false)}>
          <h3 className="recipes-import-title">Import a recipe</h3>
          <p className="recipes-import-hint">Paste a link, or the text of a recipe you already have.</p>
          <label className="recipes-import-field">
            <span>Recipe URL</span>
            <Input
              type="url"
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="https://…"
              disabled={importing || importText.trim() !== ''}
            />
          </label>
          <label className="recipes-import-field">
            <span>Or paste the recipe</span>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={6}
              placeholder="Ingredients and steps…"
              disabled={importing || importUrl.trim() !== ''}
            />
          </label>
          <div className="recipes-import-actions">
            <Button variant="quiet" onClick={() => setImportOpen(false)} disabled={importing}>
              Cancel
            </Button>
            <Button
              variant="create"
              onClick={importRecipe}
              disabled={importing || (!importUrl.trim() && !importText.trim())}
            >
              {importing ? 'Importing…' : 'Import'}
            </Button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
