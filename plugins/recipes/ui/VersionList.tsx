/**
 * @file plugins/recipes/ui/VersionList.tsx
 * @stamp 2026-12-01
 * @architectural-role Pure Presentation — one recipe's versions as tappable rows with a disclosure diff
 * @description
 * The Versions list. Each row is a version with the four things that decide anything: what it is
 * called, how many times it was made, what it scored, and why it exists. The diff is a **disclosure**,
 * not a mode — a row says "3 changes ›" and opens in place.
 *
 * Two rules, both from how this is used rather than from taste:
 *
 *  - **Only one row open at a time on a phone.** Expanding pushes everything down; tap three rows and
 *    the list is gone. On a wide screen several stay open, because the whole point is comparing
 *    versions side by side. That is the parent's rule (it owns `openVersionIds`), so this component
 *    neither knows nor cares which width it is in.
 *  - **A row with nothing to compare says so once.** The first version has no parent, so its
 *    disclosure is absent rather than opening onto "no changes".
 *
 * The diff needs both snapshots, so opening a row fetches `get_recipe_version` for that version — and
 * that one call returns the parent's snapshot too, which is why a fork off v2 shows its diff against
 * v2 rather than against v3.
 *
 * Presentation only: the parent owns the versions, the fetched diffs and the open row. This component
 * takes them and renders.
 *
 * @api-declaration
 *   VersionList — props: versions, plannedCount, diffs (by versionId), openVersionIds, onToggle(version),
 *     onPromote?, onOpenVersion?, onBranch?, onEditNote?, busyVersionId?
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeVersionSummary, RecipeVersionResult } from './api-types';
import { Button } from '@dibbler/frontend/ui';
import RecipeDiffView from './RecipeDiffView';
import { madeLabel, plannedVsMade, versionLabel } from './recipesVersionFormat';

import { firstLine } from './recipeVersionDiff';
import './VersionList.css';

interface VersionListProps {
  versions: RecipeVersionSummary[];
  /** The recipe's plan count, shown once at the top rather than repeated per version. */
  plannedCount: number;
  /** Loaded versions, by versionId, for the rows that are open. */
  diffs: Record<string, RecipeVersionResult>;
  /** Which rows are open. One id on a phone, possibly several on a wide screen — the parent decides,
   *  because it is the one that knows the width and owns the toggle. */
  openVersionIds: readonly string[];
  onToggle: (version: RecipeVersionSummary) => void;
  onPromote?: (version: RecipeVersionSummary) => void;
  onOpenVersion?: (version: RecipeVersionSummary) => void;
  onBranch?: (version: RecipeVersionSummary) => void;
  /** Amend the note (and name) on a version without opening it. The note is the one part of a
   *  version that is not frozen. */
  onEditNote?: (version: RecipeVersionSummary) => void;
  /** The version an action is in flight for, so its buttons can disable without freezing the list. */
  busyVersionId?: string | null;
}

function diffLabel(diff: RecipeVersionResult | undefined): string {
  if (!diff || !diff.found) return 'changes…';
  if (!diff.parent) return '';
  return `changes from ${versionLabel(diff.parent.versionNo, diff.parent.name)}`;
}

export default function VersionList({
  versions,
  plannedCount,
  diffs,
  openVersionIds,
  onToggle,
  onPromote,
  onOpenVersion,
  onBranch,
  onEditNote,
  busyVersionId,
}: VersionListProps) {
  if (versions.length === 0) {
    return <p className="version-list-empty">No versions yet.</p>;
  }

  const madeTotal = versions.reduce((total, v) => total + v.batchCount, 0);
  const summary = plannedVsMade(plannedCount, madeTotal);

  return (
    <div className="version-list">
      {summary && <p className="version-list-summary">{summary}</p>}

      <ul className="version-rows">
        {versions.map((version) => {
          const label = versionLabel(version.versionNo, version.name);
          const isOpen = openVersionIds.includes(version.versionId);
          const diff = diffs[version.versionId];
          const busy = busyVersionId === version.versionId;
          const note = firstLine(version.note);
          // A version with no parent has nothing to compare, and the panel is not only the diff: it
          // is also where "Make current" and "Open" live. So a parentless version still opens — it
          // just says why there is nothing to diff. Leaving it disabled is what made those actions
          // unreachable on every version written before parent pointers were recorded.
          const hasParent = version.parentVersionId !== null;

          return (
            <li key={version.versionId} className={`version-row${version.isCurrent ? ' is-current' : ''}`}>
              <button
                type="button"
                className="version-row-head"
                aria-expanded={isOpen}
                onClick={() => onToggle(version)}
              >
                <span className="version-row-title">
                  {label}
                  {version.isCurrent && <span className="version-current-badge">current</span>}
                </span>
                <span className="version-row-meta">
                  <span className="version-row-made">{madeLabel(version.batchCount)}</span>
                  <span className="version-row-disclosure">
                    {isOpen ? 'hide' : hasParent ? 'changes ›' : 'open ›'}
                  </span>
                </span>
                {/* The note is the reason the version exists, so it is always shown — and a row
                    without one says so, because that is the row most in need of a note. */}
                <span className={`version-row-note${note ? '' : ' is-empty'}`}>
                  {note || 'no note yet'}
                </span>
              </button>

              {isOpen && (
                <div className="version-row-body">
                  {diff?.found ? (
                    diff.parent ? (
                      <RecipeDiffView
                        before={diff.parent.snapshot}
                        after={diff.snapshot}
                        label={diffLabel(diff)}
                      />
                    ) : (
                      <p className="recipe-diff-empty">
                        Nothing to compare against — this version has no predecessor recorded.
                      </p>
                    )
                  ) : (
                    <p className="recipe-diff-empty">Loading…</p>
                  )}

                  <div className="version-row-actions">
                    {!version.isCurrent && onPromote && (
                      <Button variant="create" size="sm" disabled={busy} onClick={() => onPromote(version)}>
                        Make current
                      </Button>
                    )}
                    {onOpenVersion && (
                      <Button variant="quiet" size="sm" disabled={busy} onClick={() => onOpenVersion(version)}>
                        Open
                      </Button>
                    )}
                    {onBranch && (
                      <Button variant="quiet" size="sm" disabled={busy} onClick={() => onBranch(version)}>
                        Branch from this
                      </Button>
                    )}
                    {onEditNote && (
                      <Button variant="quiet" size="sm" disabled={busy} onClick={() => onEditNote(version)}>
                        {version.note ? 'Edit note' : 'Add note'}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
