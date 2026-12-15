/**
 * @file plugins/recipes/ui/RecipeView.tsx
 * @stamp 2026-11-30
 * @architectural-role Stateful Owner — owns one recipe's loaded detail, its scaled view and the scale input
 * @description
 * The Recipes tab with a target: one recipe, loaded by id. It is the reading surface — meta line,
 * tags, the optional scale control, ingredients, then instructions — and it is what "open a recipe
 * in its own tab" opens. Every piece of state here belongs to this tab alone, which is the point:
 * two recipe tabs can be open at different scales and neither disturbs the other.
 *
 * Two loads fire together and `scale_recipe` is best-effort. If scaling fails (or the recipe has no
 * serving count to scale from), the unscaled structured ingredients from `get_recipe` still render —
 * a recipe is readable before it is scalable. Scaling is deliberately buttonless: the effect fires as
 * the number input settles, debounced so typing "12" does not first scale to "1".
 *
 * A recipe that is gone — deleted from another tab, or from a chat turn — is not an error. The view
 * renders a "no longer exists" panel with a way back to the board rather than a red banner, because
 * the person is looking at a tab whose subject has legitimately ended. It cannot retarget or close
 * its own tab: the tab's target belongs to the shell, so the panel offers to open the board instead.
 *
 * "Copy" and "Download" both go through `recipeToMarkdown` (recipeFormat.ts), so what a person pastes
 * into a chat and what a person saves as a file are the same document.
 *
 * @api-declaration
 * RecipeView — props: apiKey, recipeId, and the shell's onOpenView/onTitleChange/onRecipeDeleted.
 *
 * @contract
 *   assertions:
 *     purity:          impure (loads, scales, renames and deletes through api/client)
 *     state_ownership: [loaded detail, scaled result, target-servings input, show-original toggle, loading/error, scaling, deleting, copied flag]
 *     external_io:     [api/client, navigator.clipboard]
 */

import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '@dibbler/frontend/api/client';
import type {
  DeleteRecipeResult,
  RecipeDetailResult,
  RecipeIngredient,
  ScaleRecipeResult,
  ScaledIngredient,
  UpdateRecipeResult,
} from './api-types';
import type { SummonableType } from '@dibbler/frontend/hooks/useTabs';
import { Button, Chip, EmptyState, Input, Page, confirmDialog, showToast } from '@dibbler/frontend/ui';
import { displayAmount, displayItem, effectiveBaseServings } from './recipesViewFormat';
import { metaLine, ratingLabel, recipeToMarkdown } from './recipeFormat';
import { isHttpUrl } from './httpUrl';
import RatingStars from './RatingStars';
import { RecipeBatchesPanel, RecipeVersionsPanel } from './recipeVersionPanels';
import './RecipeView.css';
import './recipeSheets.css';

interface RecipeViewProps {
  apiKey: string | null;
  /** The recipe this tab shows. Its identity: a rename does not change it. */
  recipeId: string;
  /** Open another destination — used by the "no longer exists" panel to return to the board. */
  onOpenView?: (type: SummonableType, opts?: { target?: string; title?: string }) => void;
  /** Keep the tab strip's label in step with the recipe's name. */
  onTitleChange?: (title: string) => void;
}

export default function RecipeView({
  apiKey,
  recipeId,
  onOpenView,
  onTitleChange,
}: RecipeViewProps) {
  const [detail, setDetail] = useState<RecipeDetailResult | null>(null);
  const [scaled, setScaled] = useState<ScaleRecipeResult | null>(null);
  const [targetServingsInput, setTargetServingsInput] = useState('');
  const [scaling, setScaling] = useState(false);
  // One toggle for the whole ingredients list, next to the "Ingredients" heading — not a button per
  // row. Opening it shows each ingredient's original line, which is the validation moment for the
  // LLM's structuring pass right after an import.
  const [showOriginal, setShowOriginal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  // Bumped whenever this page changes the recipe (an edit, a promotion), so the Versions and Made
  // panels re-read rather than showing the list as it was a moment ago.
  const [versionsKey, setVersionsKey] = useState(0);

  // The edit sheet. Editing is how versions get made — an edit mints one, and the note field is why
  // it exists — so the form is on the page rather than only reachable from chat.
  const [editOpen, setEditOpen] = useState(false);
  const [editIngredients, setEditIngredients] = useState('');
  const [editInstructions, setEditInstructions] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editServings, setEditServings] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editName, setEditName] = useState('');
  const [saving, setSaving] = useState(false);
  // The edit sheet sits under the actions row, but a person can press Edit while scrolled a long way
  // down a recipe — and then the form opens above the viewport and nothing appears to happen. This
  // ref is how the sheet announces itself instead.
  const editSheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setDetail(null);
    setScaled(null);
    setShowOriginal(false);

    callTool<RecipeDetailResult>('get_recipe', { recipe_id: recipeId }, apiKey)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        if (d.found && d.mealName) onTitleChange?.(d.mealName);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'failed to load recipe');
      });

    // Best-effort: the deployment default (or the recipe's own base) scaled view. A failure here
    // leaves the unscaled ingredients from get_recipe rendering, which is the documented fallback.
    callTool<ScaleRecipeResult>('scale_recipe', { recipe_id: recipeId }, apiKey)
      .then((s) => {
        if (cancelled) return;
        setScaled(s);
        if (s.found && s.scaled) setTargetServingsInput(String(s.targetServings));
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId, apiKey]);

  // Re-reads the recipe after a promotion, which is the one action that changes the content without
  // this page having done the editing. Named rather than inlined so the promotion callback reads as
  // "the recipe changed", which is what it means.
  async function reloadDetail() {
    try {
      const d = await callTool<RecipeDetailResult>('get_recipe', { recipe_id: recipeId }, apiKey);
      setDetail(d);
      if (d.found) setVersionsKey((k) => k + 1);
    } catch {
      // A failed re-read leaves the previous content on screen; the panels have their own reload.
    }
  }

  async function scaleTo(target: number) {
    setScaling(true);
    setError(null);
    try {
      setScaled(await callTool<ScaleRecipeResult>('scale_recipe', { recipe_id: recipeId, target_servings: target }, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to scale recipe');
    } finally {
      setScaling(false);
    }
  }

  // Debounced so typing "12" fires one call rather than two, and skipped when the server is already
  // showing that number.
  useEffect(() => {
    const target = Number(targetServingsInput);
    if (!Number.isFinite(target) || target <= 0) return;
    if (scaled?.found && scaled.scaled && scaled.targetServings === target) return;
    const timeout = setTimeout(() => scaleTo(target), 400);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetServingsInput]);

  function resetScale() {
    const baseServings = effectiveBaseServings(detail, scaled);
    if (baseServings === null) return;
    setTargetServingsInput(String(baseServings));
  }

  async function toggleFavourite() {
    if (!detail?.found) return;
    const next = !detail.isFavorite;
    setDetail({ ...detail, isFavorite: next });
    try {
      const result = await callTool<UpdateRecipeResult>(
        'update_recipe',
        { recipe_id: recipeId, isFavorite: next },
        apiKey,
      );
      if (!result.found) throw new Error('recipe no longer exists');
    } catch (err) {
      setDetail((d) => (d?.found ? { ...d, isFavorite: !next } : d));
      setError(err instanceof ApiError ? err.message : 'failed to update recipe');
    }
  }

  // Same bargain as the star: patch the loaded recipe, revert if the server refuses. `null` is a real
  // value (clear the score), so it is sent as-is.
  async function setRecipeRating(next: number | null) {
    if (!detail?.found) return;
    const previous = detail.rating;
    setDetail({ ...detail, rating: next });
    try {
      const result = await callTool<UpdateRecipeResult>(
        'update_recipe',
        { recipe_id: recipeId, rating: next },
        apiKey,
      );
      if (!result.found) throw new Error('recipe no longer exists');
    } catch (err) {
      setDetail((d) => (d?.found ? { ...d, rating: previous } : d));
      setError(err instanceof ApiError ? err.message : 'failed to rate recipe');
    }
  }

  function openEdit() {
    if (!detail?.found) return;
    setEditIngredients(detail.ingredients.map((ing) => ing.raw).join('\n'));
    // Instructions flatten to one step per line, losing section grouping: a form that could express
    // sections needs a nested editor, and a plain list is the honest 90% — the sections survive until
    // someone edits, at which point they are told so.
    setEditInstructions(detail.instructions.flatMap((step) => (typeof step === 'string' ? [step] : step.steps)).join('\n'));
    setEditTags(detail.tags.join(', '));
    setEditServings(detail.servings ?? '');
    setEditNote('');
    setEditName('');
    setEditOpen(true);
    // After paint, not before: the element does not exist until the state above has rendered.
    requestAnimationFrame(() => editSheetRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }

  async function saveEdit() {
    if (!detail?.found || saving) return;
    const ingredients = editIngredients.split('\n').map((l) => l.trim()).filter(Boolean);
    const instructions = editInstructions.split('\n').map((l) => l.trim()).filter(Boolean);
    if (ingredients.length === 0) {
      setError('a recipe needs at least one ingredient');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await callTool<UpdateRecipeResult>(
        'update_recipe',
        {
          recipe_id: recipeId,
          ingredients,
          instructions,
          tags: editTags.split(',').map((t) => t.trim()).filter(Boolean),
          servings: editServings.trim() || undefined,
          versionNote: editNote.trim() || undefined,
          versionName: editName.trim() || undefined,
        },
        apiKey,
      );
      if (!result.found) throw new Error('recipe no longer exists');
      setEditOpen(false);
      await reloadDetail();
      showToast({
        message: result.versionNo ? `Saved as v${result.versionNo}` : 'Saved',
        tone: 'success',
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save the recipe');
    } finally {
      setSaving(false);
    }
  }

  async function copyMarkdown() {
    if (!detail?.found) return;
    try {
      await navigator.clipboard.writeText(recipeToMarkdown(detail));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast({ message: 'Could not copy the recipe — the clipboard refused', tone: 'danger' });
    }
  }

  function downloadMarkdown() {
    if (!detail?.found) return;
    const blob = new Blob([recipeToMarkdown(detail)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${detail.mealName.replace(/[^\w\d -]+/g, '').trim() || 'recipe'}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function removeRecipe() {
    if (!detail?.found) return;
    const ok = await confirmDialog({
      title: `Delete “${detail.mealName}”?`,
      body: 'This cannot be undone.',
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    setError(null);
    try {
      const result = await callTool<DeleteRecipeResult>('delete_recipe', { recipe_id: recipeId }, apiKey);
      if (!result.deleted) throw new Error('recipe no longer exists');
      // The tab's target belongs to the shell, so this view cannot retarget itself; it shows the
      // same "gone" panel a recipe deleted elsewhere produces, with a way back to the board.
      setDetail({ found: false, mealName: detail.mealName, recipeId });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete recipe');
      setDeleting(false);
    }
  }

  const backToBoard = () => onOpenView?.('recipes');

  if (detail && !detail.found) {
    return (
      <Page width={50}>
        <EmptyState>This recipe no longer exists.</EmptyState>
        <div className="recipe-gone-actions">
          <Button variant="quiet" onClick={backToBoard}>
            Back to recipes
          </Button>
        </div>
      </Page>
    );
  }

  if (!detail) {
    return (
      <Page width={50}>
        {error && <div className="error-banner">{error}</div>}
        <EmptyState>Loading…</EmptyState>
      </Page>
    );
  }

  const ingredients: (RecipeIngredient | ScaledIngredient)[] =
    scaled?.found && scaled.scaled ? scaled.ingredients : detail.ingredients;
  const baseServings = effectiveBaseServings(detail, scaled);

  return (
    <Page width={50} className="recipe-page">
      {error && <div className="error-banner">{error}</div>}

      <article className="recipe-detail">
        <div className="recipe-head">
          <h2>{detail.mealName}</h2>
          <div className="recipe-head-actions">
            <button
              type="button"
              className={`recipe-star${detail.isFavorite ? ' is-on' : ''}`}
              aria-pressed={detail.isFavorite}
              title={detail.isFavorite ? 'Remove from favourites' : 'Add to favourites'}
              onClick={toggleFavourite}
            >
              {detail.isFavorite ? '♥' : '♡'}
            </button>
          </div>
        </div>

        <div className="recipe-rating">
          <RatingStars value={detail.rating} size={1.3} onChange={setRecipeRating} />
          <span className="recipe-rating-label">{ratingLabel(detail.rating)}</span>
        </div>

        {metaLine(detail) && <p className="recipe-meta">{metaLine(detail)}</p>}

        {/* The recipe owns the outbound pointer. A meal plan row links in to this page; the one real
            browser tab a recipe offers is the page it was imported from. */}
        {isHttpUrl(detail.sourceUrl) && (
          <a className="recipe-source" href={detail.sourceUrl} target="_blank" rel="noreferrer">
            View original page ↗
          </a>
        )}

        {detail.tags.length > 0 && (
          <div className="recipe-tags">
            {detail.tags.map((t) => (
              <Chip key={t} static>
                {t}
              </Chip>
            ))}
          </div>
        )}

        <div className="recipe-actions">
          <Button variant="quiet" size="sm" onClick={copyMarkdown}>
            {copied ? 'Copied' : 'Copy as text'}
          </Button>
          <Button variant="quiet" size="sm" onClick={downloadMarkdown}>
            Download .md
          </Button>
          <Button variant="quiet" size="sm" onClick={openEdit}>
            Edit
          </Button>
          <Button variant="quiet" size="sm" onClick={() => window.print()}>
            Print
          </Button>
          <Button
            variant="quiet"
            size="sm"
            className="recipe-delete"
            onClick={removeRecipe}
            disabled={deleting}
            title="Delete recipe"
          >
            Delete
          </Button>
        </div>

        {editOpen && (
          <div className="version-sheet recipe-edit-sheet" ref={editSheetRef}>
            <h3>Edit the recipe</h3>
            {/* First, not last. The note is what the history is for, and a field below two
                eight-row editors is a field nobody finds. */}
            <label className="version-field">
              <span>Why this version? (the note in the history)</span>
              <textarea
                rows={3}
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="Two carrots, and the celery was woody so I halved it."
              />
            </label>
            <label className="version-field">
              <span>Name this version (optional)</span>
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Fennel" />
            </label>
            <p className="version-batches-hint">Saving makes a new version.</p>
            <label className="version-field">
              <span>Ingredients (one per line)</span>
              <textarea rows={8} value={editIngredients} onChange={(e) => setEditIngredients(e.target.value)} />
            </label>
            <label className="version-field">
              <span>Steps (one per line; section headings are flattened)</span>
              <textarea rows={8} value={editInstructions} onChange={(e) => setEditInstructions(e.target.value)} />
            </label>
            <label className="version-field">
              <span>Tags (comma separated)</span>
              <Input value={editTags} onChange={(e) => setEditTags(e.target.value)} />
            </label>
            <label className="version-field">
              <span>Servings</span>
              <Input value={editServings} onChange={(e) => setEditServings(e.target.value)} placeholder="4-6" />
            </label>
            <div className="version-sheet-actions">
              <Button variant="quiet" onClick={() => setEditOpen(false)} disabled={saving}>
                Cancel
              </Button>
              <Button variant="create" onClick={saveEdit} disabled={saving}>
                {saving ? 'Saving…' : 'Save as new version'}
              </Button>
            </div>
          </div>
        )}


        {baseServings !== null && (
          <div className="recipe-scale">
            <label>
              Scale to
              <input
                type="number"
                min="1"
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                value={targetServingsInput}
                onChange={(e) => setTargetServingsInput(e.target.value)}
              />
              servings
            </label>
            {scaling && <span className="status-text">scaling…</span>}
            {scaled?.found && scaled.scaled && scaled.targetServings !== scaled.baseServings && (
              <button type="button" onClick={resetScale} disabled={scaling}>
                Reset to original ({baseServings})
              </button>
            )}
          </div>
        )}

        <div className="ingredients-heading">
          <h3>Ingredients</h3>
          <button type="button" className="raw-toggle" onClick={() => setShowOriginal((v) => !v)}>
            {showOriginal ? 'hide original' : 'show original'}
          </button>
        </div>
        <ul>
          {ingredients.map((ing, i) => {
            const amount = displayAmount(ing);
            return (
              <li key={i}>
                {amount ? (
                  <>
                    <span className="ingredient-amount">{amount}</span> | <span className="ingredient-item">{displayItem(ing)}</span>
                  </>
                ) : (
                  <span className="ingredient-item">{displayItem(ing)}</span>
                )}
                {showOriginal && <div className="ingredient-raw">{ing.raw}</div>}
              </li>
            );
          })}
        </ul>

        <h3>Instructions</h3>
        {detail.instructions.map((step, i) =>
          typeof step === 'string' ? (
            <p key={i}>{step}</p>
          ) : (
            <div key={i}>
              <h4>{step.section}</h4>
              <ol>
                {step.steps.map((s, j) => (
                  <li key={j}>{s}</li>
                ))}
              </ol>
            </div>
          ),
        )}

        {/* Where this recipe came from, when it is a copy. The name is stored on the row, so this
            line survives the parent being deleted — it just stops being a link. */}
        {detail.forkedFromName && (
          <p className="recipe-forked-from">
            Copied from{' '}
            {detail.forkedFromRecipeId ? (
              <button
                type="button"
                className="recipe-forked-link"
                onClick={() => onOpenView?.('recipes', { target: detail.forkedFromRecipeId!, title: detail.forkedFromName! })}
              >
                {detail.forkedFromName}
              </button>
            ) : (
              <span>{detail.forkedFromName} (deleted)</span>
            )}
          </p>
        )}


        <RecipeBatchesPanel apiKey={apiKey} versionId={detail.currentVersionId} refreshKey={versionsKey} />

        {/* Versions last, below Made. Made is about the recipe as it stands — what you actually
            cooked — so it belongs next to the instructions; the version history is what you consult
            when you are deciding whether to cook it differently, which is a rarer errand. Both are
            also full-width sections, and placing them this way means the page reads
            recipe → made → history rather than recipe → history → made. */}
        <RecipeVersionsPanel
          apiKey={apiKey}
          recipeId={recipeId}
          refreshKey={versionsKey}
          onOpenVersion={(versionId, title) =>
            onOpenView?.('recipes', { target: `${recipeId}::${versionId}`, title: `${detail.mealName} · ${title}` })
          }
          onPromoted={() => {
            setVersionsKey((k) => k + 1);
            void reloadDetail();
          }}
        />
      </article>
    </Page>
  );
}
