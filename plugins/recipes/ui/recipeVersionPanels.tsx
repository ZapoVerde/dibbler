/**
 * @file plugins/recipes/ui/recipeVersionPanels.tsx
 * @stamp 2026-12-01
 * @architectural-role Stateful Owner — the recipe page's Versions and Batches sections
 * @description
 * The two panels the recipe page shows below the recipe: its versions (with the diff disclosure) and
 * the makings of the current version. Each is its own stateful owner because each fetches something
 * the page does not otherwise need, and the recipe page should not grow both loads.
 *
 * **Why the one-open-row rule lives here.** `VersionList` is presentation; this component owns
 * `openVersionId` and therefore owns "only one row open at a time on a phone, several on a wide
 * screen". On a phone an expanded diff pushes everything below it down, so opening a second row
 * closes the first; on a wide screen you are comparing, so several stay open. It is one rule keyed on
 * `useWideMenuLayout`, the same media query every other breakpoint in the app uses.
 *
 * **Why the diff is fetched, not carried.** Diffs need two snapshots and `get_recipe_versions` returns
 * summaries only (a twenty-version recipe must not ship twenty recipes to draw a list). Opening a row
 * fetches `get_recipe_version` for that version, which returns the parent's snapshot alongside it —
 * so a fork off v2 diffs against v2, not against whatever is next in the list.
 *
 * The panels reload when the view says a recipe changed (`refreshKey`), because an edit on the recipe
 * page mints a version and the list would otherwise show the one before it.
 *
 * @api-declaration
 *   RecipeVersionsPanel — props: apiKey, recipeId, refreshKey?, onOpenVersion?, onPromoted?
 *   RecipeBatchesPanel — props: apiKey, versionId, refreshKey?
 *
 * @contract
 *   assertions:
 *     purity:          impure (loads versions, diffs and batches through api/client)
 *     state_ownership: [version list and counts, loaded diffs, the open version id, batch list and draft, loading/error/busy]
 *     external_io:     [api/client]
 */

import { useEffect, useState } from 'react';
import { ApiError, callTool } from '@dibbler/frontend/api/client';
import type {
  PromoteRecipeVersionResult,
  RecipeBatch,
  RecipeVersionResult,
  RecipeVersionsResult,
  UpdateRecipeVersionResult,
} from './api-types';
import { Button, Input, showToast } from '@dibbler/frontend/ui';
import { useWideMenuLayout } from '@dibbler/frontend/hooks/useWideMenuLayout';
import VersionList from './VersionList';
import { firstLine } from './recipeVersionDiff';
import { isoDayInZone, loggedLaterText } from './recipesVersionFormat';
import { getTimezone } from '@dibbler/frontend/api/client';
import './VersionList.css';

interface RecipeVersionsPanelProps {
  apiKey: string | null;
  recipeId: string;
  /** Bumped by the recipe page after an edit, so a newly minted version appears immediately. */
  refreshKey?: number;
  onOpenVersion?: (versionId: string, title: string) => void;
  /** Called after a promotion so the recipe page can reload the now-current content. */
  onPromoted?: () => void;
}

export function RecipeVersionsPanel({
  apiKey,
  recipeId,
  refreshKey = 0,
  onOpenVersion,
  onPromoted,
}: RecipeVersionsPanelProps) {
  const wide = useWideMenuLayout();
  const [data, setData] = useState<RecipeVersionsResult | null>(null);
  const [diffs, setDiffs] = useState<Record<string, RecipeVersionResult>>({});
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [busyVersionId, setBusyVersionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The version whose note is being edited inline, and the draft. The note is editable because it
   *  is not part of the frozen snapshot — it says why the version exists. */
  const [noteFor, setNoteFor] = useState<{ versionId: string; versionNo: number } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  async function reload() {
    try {
      setData(await callTool<RecipeVersionsResult>('get_recipe_versions', { recipe_id: recipeId }, apiKey));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load versions');
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId, apiKey, refreshKey]);

  async function loadDiff(versionId: string) {
    if (diffs[versionId]) return;
    try {
      const result = await callTool<RecipeVersionResult>('get_recipe_version', { version_id: versionId }, apiKey);
      setDiffs((current) => ({ ...current, [versionId]: result }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load that version');
      // Record the failure so the row stops saying "Loading…" — it opens to an error, not to a
      // spinner that never resolves.
      setDiffs((current) => ({
        ...current,
        [versionId]: { found: false, versionId },
      }));
    }
  }

  function toggle(version: { versionId: string }) {
    const isOpen = openIds.includes(version.versionId);
    if (isOpen) {
      setOpenIds(openIds.filter((id) => id !== version.versionId));
      return;
    }
    void loadDiff(version.versionId);
    // Phone: one at a time. Wide: several, because comparing is the point.
    setOpenIds(wide ? [...openIds, version.versionId] : [version.versionId]);
  }

  async function promote(version: { versionId: string; versionNo: number; name: string | null }) {
    setBusyVersionId(version.versionId);
    setError(null);
    try {
      const result = await callTool<PromoteRecipeVersionResult>(
        'promote_recipe_version',
        { version_id: version.versionId },
        apiKey,
      );
      if (!result.promoted) throw new Error(result.reason);
      showToast({
        message: result.alreadyCurrent ? 'That version was already current' : 'Now current',
        detail: version.name ?? `v${version.versionNo}`,
        tone: 'success',
      });
      await reload();
      setOpenIds([]);
      onPromoted?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to make that version current');
    } finally {
      setBusyVersionId(null);
    }
  }

  async function saveNote() {
    if (!noteFor) return;
    setSavingNote(true);
    setError(null);
    try {
      const result = await callTool<UpdateRecipeVersionResult>(
        'update_recipe_version',
        { version_id: noteFor.versionId, note: noteDraft },
        apiKey,
      );
      if (!result.updated) throw new Error('that version no longer exists');
      setNoteFor(null);
      setNoteDraft('');
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save the note');
    } finally {
      setSavingNote(false);
    }
  }

  if (!data) {
    return (
      <section className="version-panel">
        {error && <div className="error-banner">{error}</div>}
      </section>
    );
  }

  return (
    <section className="version-panel">
      <div className="version-panel-head">
        <h3>Versions</h3>
        <span className="version-panel-count">{data.versions.length}</span>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <VersionList
        versions={data.versions}
        plannedCount={data.plannedCount}
        diffs={diffs}
        openVersionIds={openIds}
        onToggle={toggle}
        busyVersionId={busyVersionId}
        onPromote={promote}
        // No branch action here: branching needs the name-and-note sheet, which lives on the version
        // page. A "Branch from this" button that only opened that page would promise a sheet it does
        // not have.
        onOpenVersion={(v) => onOpenVersion?.(v.versionId, v.name ?? `v${v.versionNo} · recipe`)}
        onEditNote={(v) => {
          setNoteFor({ versionId: v.versionId, versionNo: v.versionNo });
          setNoteDraft(v.note ?? '');
        }}
      />

      {noteFor && (
        <div className="version-sheet">
          <h3>Why does v{noteFor.versionNo} exist?</h3>
          <label className="version-field">
            <span>The note shown in the history</span>
            <textarea
              rows={3}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="Two carrots, and the celery was woody so I halved it."
            />
          </label>
          <div className="version-sheet-actions">
            <Button variant="quiet" onClick={() => setNoteFor(null)} disabled={savingNote}>
              Cancel
            </Button>
            <Button variant="create" onClick={saveNote} disabled={savingNote}>
              {savingNote ? 'Saving…' : 'Save note'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

interface RecipeBatchesPanelProps {
  apiKey: string | null;
  /** The current version. Batches belong to a version, so this is what "made it" attaches to. */
  versionId: string | null;
  refreshKey?: number;
}

export function RecipeBatchesPanel({ apiKey, versionId, refreshKey = 0 }: RecipeBatchesPanelProps) {
  const [batches, setBatches] = useState<RecipeBatch[]>([]);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [today, setToday] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    if (!versionId) return;
    try {
      setBatches(await callTool<RecipeBatch[]>('list_recipe_batches', { version_id: versionId }, apiKey));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load batches');
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionId, apiKey, refreshKey]);

  useEffect(() => {
    (async () => {
      let zone = 'UTC';
      try {
        zone = await getTimezone(apiKey);
      } catch {
        // UTC is the documented fallback; a failed zone read must not block recording a batch.
      }
      const day = isoDayInZone(new Date(), zone);
      setToday(day);
      setDate(day);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  async function add() {
    if (!versionId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await callTool<{ added: boolean; reason?: string }>(
        'add_recipe_batch',
        { version_id: versionId, made_on: date || undefined, note: note.trim() || undefined },
        apiKey,
      );
      if (!result.added) throw new Error(result.reason ?? 'could not record the batch');
      setOpen(false);
      setNote('');
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to record the batch');
    } finally {
      setBusy(false);
    }
  }

  if (!versionId) return null;

  return (
    <section className="version-panel">
      <div className="version-panel-head">
        <h3>Made</h3>
        <Button variant="quiet" size="sm" onClick={() => setOpen(true)} disabled={busy}>
          + Record
        </Button>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <p className="version-batches-hint">
        A batch is one making: the date and how it went. Planned meals are counted separately — the plan
        records intentions, this records what was actually cooked.
      </p>
      {batches.length === 0 ? (
        <p className="version-batches-empty">Not made yet.</p>
      ) : (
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
      )}

      {open && (
        <div className="version-sheet">
          <h3>Record a batch</h3>
          <label className="version-field">
            <span>Made on</span>
            <Input type="date" value={date} max={today || undefined} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="version-field">
            <span>How did it go?</span>
            <textarea
              rows={4}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="14 days macerating. Cleaner, needs more orange peel."
            />
          </label>
          <div className="version-sheet-actions">
            <Button variant="quiet" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="create" onClick={add} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
