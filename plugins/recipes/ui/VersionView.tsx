/**
 * @file plugins/recipes/ui/VersionView.tsx
 * @stamp 2026-12-01
 * @architectural-role Stateful Owner — owns one version's loaded snapshot, its batches, and its branch/batch drafts
 * @description
 * The page for one version, opened in its own tab. It exists because viewing a version must not mean
 * becoming it: the recipe page always shows the current version, and an experiment is read here until
 * someone presses "Make current". That is the whole reason this is a separate tab rather than a mode
 * on the recipe page — a mode would make "am I looking at the recipe?" a question about state you have
 * to remember.
 *
 * The banner is the point of the page: "Viewing v3 · Fennel — v2 · Star anise is current" with the one
 * action you came to take. On a phone it sits directly under the title bar, because the thing you came
 * to do must not be something you scroll to find.
 *
 * Batches live here, not on the recipe page, because a batch belongs to a version ("I made the fennel
 * one on the 30th"). Adding one is a sheet rather than a sticky bar: the note is multi-line and wants
 * the keyboard, and `TextareaSheet` already handles that app-wide.
 *
 * @api-declaration
 * VersionView — props: apiKey, recipeId, versionId, onOpenView?. Opens recipe tabs for the parent
 *   version and for the current version.
 *
 * @contract
 *   assertions:
 *     purity:          impure (loads and mutates versions and batches through api/client)
 *     state_ownership: [loaded version, its batches, the batch draft, branch draft, open batch id, loading/error/busy flags]
 *     external_io:     [api/client]
 */

import { useEffect, useState } from 'react';
import { ApiError, callTool, getTimezone } from '@dibbler/frontend/api/client';
import type {
  BranchRecipeVersionResult,
  PromoteRecipeVersionResult,
  RecipeBatch,
  RecipeVersionResult,
  UpdateRecipeVersionResult,
} from './api-types';
import type { SummonableType } from '@dibbler/frontend/hooks/useTabs';
import { Button, EmptyState, Input, Page, showToast } from '@dibbler/frontend/ui';
import { metaLine } from './recipeFormat';
import { firstLine } from './recipeVersionDiff';
import { isoDayInZone, loggedLaterText, madeLabel } from './recipesVersionFormat';
import RecipeDiffView from './RecipeDiffView';
import './VersionView.css';
import './recipeSheets.css';

interface VersionViewProps {
  apiKey: string | null;
  recipeId: string;
  versionId: string;
  onOpenView?: (type: SummonableType, opts?: { target?: string; title?: string }) => void;
}

export default function VersionView({ apiKey, recipeId, versionId, onOpenView }: VersionViewProps) {
  const [version, setVersion] = useState<RecipeVersionResult | null>(null);
  const [batches, setBatches] = useState<RecipeBatch[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [batchOpen, setBatchOpen] = useState(false);
  const [batchDate, setBatchDate] = useState('');
  const [batchNote, setBatchNote] = useState('');

  const [noteEditing, setNoteEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  const [branchOpen, setBranchOpen] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [branchNote, setBranchNote] = useState('');

  const [today, setToday] = useState('');

  async function reload() {
    try {
      const detail = await callTool<RecipeVersionResult>('get_recipe_version', { version_id: versionId }, apiKey);
      setVersion(detail);
      if (detail.found) {
        setBatches(await callTool<RecipeBatch[]>('list_recipe_batches', { version_id: versionId }, apiKey));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load this version');
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionId, apiKey]);

  // "Today" is the workspace's day, so a batch dated today matches what the member would write on paper.
  useEffect(() => {
    (async () => {
      let zone = 'UTC';
      try {
        zone = await getTimezone(apiKey);
      } catch {
        // A failed zone read is not worth blocking the page on; UTC is the documented fallback.
      }
      const day = isoDayInZone(new Date(), zone);
      setToday(day);
      setBatchDate(day);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  // The note is the one part of a version that is not frozen. It says why the version exists, which
  // is a thing people get wrong first and right later — and every backfilled version carries
  // "Created before versions existed" until someone replaces it.
  async function saveNote() {
    setSavingNote(true);
    setError(null);
    try {
      const result = await callTool<UpdateRecipeVersionResult>(
        'update_recipe_version',
        { version_id: versionId, note: noteDraft, name: nameDraft || null },
        apiKey,
      );
      if (!result.updated) throw new Error('that version no longer exists');
      setNoteEditing(false);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save the note');
    } finally {
      setSavingNote(false);
    }
  }

  async function promote() {
    if (!version?.found) return;
    setBusy(true);
    setError(null);
    try {
      const result = await callTool<PromoteRecipeVersionResult>(
        'promote_recipe_version',
        { version_id: versionId },
        apiKey,
      );
      if (!result.promoted) throw new Error(result.reason);
      showToast({
        message: result.alreadyCurrent ? 'That version was already current' : 'Now current',
        detail: version.name ?? `v${version.versionNo}`,
        tone: 'success',
      });
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to make this version current');
    } finally {
      setBusy(false);
    }
  }

  async function addBatch() {
    if (!batchOpen) return;
    setBusy(true);
    setError(null);
    try {
      const result = await callTool<{ added: boolean; reason?: string }>(
        'add_recipe_batch',
        { version_id: versionId, made_on: batchDate || undefined, note: batchNote.trim() || undefined },
        apiKey,
      );
      if (!result.added) throw new Error(result.reason ?? 'could not record the batch');
      setBatchOpen(false);
      setBatchNote('');
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to record the batch');
    } finally {
      setBusy(false);
    }
  }

  async function branch() {
    if (!branchOpen) return;
    setBusy(true);
    setError(null);
    try {
      const result = await callTool<BranchRecipeVersionResult>(
        'branch_recipe_version',
        {
          version_id: versionId,
          name: branchName.trim() || undefined,
          note: branchNote.trim() || undefined,
        },
        apiKey,
      );
      if (!result.branched) throw new Error(result.reason);
      setBranchOpen(false);
      setBranchName('');
      setBranchNote('');
      // Open the new branch rather than leaving the person on the old one — they just made it.
      onOpenView?.('recipes', {
        target: `${recipeId}::${result.versionId}`,
        title: result.name ?? `v${result.versionNo}`,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to branch this version');
    } finally {
      setBusy(false);
    }
  }

  if (version && !version.found) {
    return (
      <Page width={50}>
        <EmptyState>This version no longer exists.</EmptyState>
        <div className="version-gone-actions">
          <Button variant="quiet" onClick={() => onOpenView?.('recipes', { target: recipeId })}>
            Back to the recipe
          </Button>
        </div>
      </Page>
    );
  }

  if (!version) {
    return (
      <Page width={50}>
        {error && <div className="error-banner">{error}</div>}
        <EmptyState>Loading…</EmptyState>
      </Page>
    );
  }

  const ingredientLines = version.snapshot.ingredients;
  // metaLine takes a found detail, which is a different shape from a version snapshot; the only part
  // it needs is the three time fields, so the adapter stays local and obvious.
  const meta = metaLine({
    found: true,
    recipeId: version.recipeId,
    mealName: version.mealName,
    ingredients: [],
    instructions: [],
    tags: version.snapshot.tags,
    prepTime: version.snapshot.prepTime,
    cookTime: version.snapshot.cookTime,
    servings: version.snapshot.servings,
    baseServings: null,
    isFavorite: false,
    rating: null,
    sourceUrl: null,
    currentVersionId: null,
    currentVersionNo: null,
    forkedFromRecipeId: null,
    forkedFromName: null,
  });

  return (
    <Page width={50} className="version-page">
      {error && <div className="error-banner">{error}</div>}

      {/* Sticky, because the decision this page exists for must not be something you scroll to. */}
      <div className={`version-banner${version.isCurrent ? ' is-current' : ''}`}>
        <div className="version-banner-text">
          <strong>
            Viewing v{version.versionNo}
            {version.name ? ` · ${version.name}` : ''}
          </strong>
          <span>
            {version.isCurrent
              ? 'This is the current version.'
              : version.currentVersionNo !== null
                ? `v${version.currentVersionNo}${version.currentVersionName ? ` · ${version.currentVersionName}` : ''} is current.`
                : 'Nothing is current — promote this to make it the recipe.'}
          </span>
        </div>
        {!version.isCurrent && (
          <Button variant="create" size="sm" disabled={busy} onClick={promote}>
            Make current
          </Button>
        )}
      </div>

      <article className="version-detail">
        <h2>
          v{version.versionNo}
          {version.name ? ` · ${version.name}` : ''}
        </h2>
        <p className="recipe-meta">
          {[version.authorName, version.createdAt, madeLabel(version.batchCount)].join(' · ')}
        </p>

        {noteEditing ? (
          <div className="version-sheet">
            <label className="version-field">
              <span>Why this version exists</span>
              <textarea
                rows={3}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Two carrots, and the celery was woody so I halved it."
              />
            </label>
            <label className="version-field">
              <span>Name (optional)</span>
              <Input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} placeholder="Fennel" />
            </label>
            <div className="version-sheet-actions">
              <Button variant="quiet" onClick={() => setNoteEditing(false)} disabled={savingNote}>
                Cancel
              </Button>
              <Button variant="create" onClick={saveNote} disabled={savingNote}>
                {savingNote ? 'Saving…' : 'Save note'}
              </Button>
            </div>
          </div>
        ) : (
          <div className="version-note-block">
            {version.note ? (
              <p className="version-note">{version.note}</p>
            ) : (
              <p className="version-note version-note--empty">No note yet — why does this version exist?</p>
            )}
            <button
              type="button"
              className="version-note-edit"
              onClick={() => {
                setNoteDraft(version.note ?? '');
                setNameDraft(version.name ?? '');
                setNoteEditing(true);
              }}
            >
              {version.note ? 'edit note' : '+ add a note'}
            </button>
          </div>
        )}

        {meta && <p className="recipe-meta">{meta}</p>}

        {version.snapshot.tags.length > 0 && (
          <p className="version-tags">{version.snapshot.tags.map((t) => `#${t}`).join(' ')}</p>
        )}

        {version.parent && (
          <details className="version-parent-diff" open>
            <summary>Changes from v{version.parent.versionNo}{version.parent.name ? ` · ${version.parent.name}` : ''}</summary>
            <RecipeDiffView before={version.parent.snapshot} after={version.snapshot} />
          </details>
        )}

        <h3>Ingredients</h3>
        <ul className="version-ingredients">
          {ingredientLines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>

        <h3>Instructions</h3>
        {version.snapshot.instructions.map((step, i) =>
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

        <div className="version-actions">
          <Button variant="quiet" size="sm" onClick={() => setBranchOpen(true)} disabled={busy}>
            Branch from this
          </Button>
          {!version.isCurrent && (
            <Button variant="quiet" size="sm" onClick={() => onOpenView?.('recipes', { target: recipeId })}>
              Go to the current version
            </Button>
          )}
        </div>

        <div className="version-batches">
          <div className="version-batches-head">
            <h3>Batches</h3>
            <Button variant="quiet" size="sm" onClick={() => setBatchOpen(true)} disabled={busy}>
              + Record a batch
            </Button>
          </div>
          <p className="version-batches-hint">
            A batch is one making — the date and how it went. The note above says why this version
            exists; a batch note says how it turned out.
          </p>

          {batches.length === 0 && <p className="version-batches-empty">Not made yet.</p>}
          <ul className="version-batch-list">
            {batches.map((batch) => {
              const logged = loggedLaterText(batch.madeOn, batch.loggedOn);
              return (
                <li key={batch.batchId} className="version-batch">
                  <div className="version-batch-head">
                    <strong>{batch.madeOn}</strong>
                    <span className="version-batch-author">
                      {batch.authorName}
                      {logged ? ` · ${logged}` : ''}
                    </span>
                  </div>
                  {batch.note && <p className="version-batch-note">{firstLine(batch.note)}</p>}
                </li>
              );
            })}
          </ul>
        </div>

        {batchOpen && (
          <div className="version-sheet">
            <h3>Record a batch</h3>
            <label className="version-field">
              <span>Made on</span>
              <Input type="date" value={batchDate} max={today || undefined} onChange={(e) => setBatchDate(e.target.value)} />
            </label>
            <label className="version-field">
              <span>How did it go?</span>
              <textarea rows={4} value={batchNote} onChange={(e) => setBatchNote(e.target.value)} placeholder="14 days macerating. Cleaner, needs more orange peel." />
            </label>
            <div className="version-sheet-actions">
              <Button variant="quiet" onClick={() => setBatchOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="create" onClick={addBatch} disabled={busy}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        )}

        {branchOpen && (
          <div className="version-sheet">
            <h3>Branch from v{version.versionNo}</h3>
            <p className="version-batches-hint">
              A branch is the same dish with a change you want to compare. It does not become current
              until you say so.
            </p>
            <label className="version-field">
              <span>Name (optional)</span>
              <Input value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Fennel" />
            </label>
            <label className="version-field">
              <span>Why this version exists</span>
              <textarea rows={3} value={branchNote} onChange={(e) => setBranchNote(e.target.value)} placeholder="Star anise dominates; fennel grows here and might give the same note with more room." />
            </label>
            <div className="version-sheet-actions">
              <Button variant="quiet" onClick={() => setBranchOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="create" onClick={branch} disabled={busy}>
                {busy ? 'Branching…' : 'Branch'}
              </Button>
            </div>
          </div>
        )}
      </article>
    </Page>
  );
}
