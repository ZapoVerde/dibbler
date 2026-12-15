/**
 * @file plugins/recipes/ui/RecipeDiffView.tsx
 * @stamp 2026-12-01
 * @architectural-role Pure Presentation — a version diff rendered for a phone
 * @description
 * The diff itself: struck-old, green-new, one line where both fit, no gutters. Deliberately not a
 * code diff — see `recipeVersionDiff.ts` for why gutters and side-by-side columns are wrong at 375px.
 *
 * Three things the drawing gets right that a generic diff would not:
 *
 *  - **A changed line is one row**, "2 carrots" struck followed by "3 carrots" in the new colour. Two
 *    rows saying "removed / added" make the reader do the pairing themselves.
 *  - **Nothing is labelled.** Colour and weight carry added vs removed; a `+`/`-` gutter would cost
 *    width the text needs. The one place words are used is a field that has no line to colour — a cook
 *    time that went from 35 min to 40 min — which reads "Cook time: 35 min → 40 min" because there is
 *    no other way to say it.
 *  - **Ingredients show the whole list; steps show only the changed ones.** Same rule as the pure
 *    module: proportion is the message for ingredients, brevity is the message for steps.
 *
 * It renders nothing at all when there is no parent to compare against, and the caller decides what
 * to say instead ("this is the first version").
 *
 * @api-declaration
 *   RecipeDiffView — props: before/after snapshots (or null before), names?, and an optional
 *     `label` line rendered above the rows ("3 changes from v2").
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeVersionSnapshot } from './api-types';
import { diffSnapshots, type DiffRow, type StepChange } from './recipeVersionDiff';
import './RecipeDiffView.css';

interface RecipeDiffViewProps {
  before: RecipeVersionSnapshot;
  after: RecipeVersionSnapshot;
  names?: { before?: string; after?: string };
  /** A sentence above the rows, e.g. "3 changes from v2". Omitted when the caller already said it. */
  label?: string;
}

function IngredientRow({ row }: { row: DiffRow }) {
  if (row.kind === 'same') return <li className="diff-row is-same">{row.text}</li>;
  if (row.kind === 'added') return <li className="diff-row is-added">{row.text}</li>;
  if (row.kind === 'removed') return <li className="diff-row is-removed">{row.text}</li>;
  return (
    <li className="diff-row is-changed">
      <span className="diff-old">{row.before}</span>
      <span className="diff-after">{row.after}</span>
    </li>
  );
}

function StepRow({ change }: { change: StepChange }) {
  return (
    <li className="diff-step">
      {change.section && <span className="diff-step-section">{change.section}</span>}
      {change.before !== null && change.after !== null ? (
        <span className="diff-row is-changed">
          <span className="diff-old">{change.before}</span>
          <span className="diff-after">{change.after}</span>
        </span>
      ) : change.after !== null ? (
        <span className="diff-row is-added">{change.after}</span>
      ) : (
        <span className="diff-row is-removed">{change.before}</span>
      )}
    </li>
  );
}

export default function RecipeDiffView({ before, after, names, label }: RecipeDiffViewProps) {
  const diff = diffSnapshots(before, after, names);
  const hasAnything = diff.ingredients.some((r) => r.kind !== 'same') || diff.steps.length > 0 || diff.fields.length > 0;

  if (!hasAnything) {
    return (
      <div className="recipe-diff">
        {label && <div className="recipe-diff-label">{label}</div>}
        <p className="recipe-diff-empty">No changes.</p>
      </div>
    );
  }

  return (
    <div className="recipe-diff">
      {label && <div className="recipe-diff-label">{label}</div>}

      {diff.fields.length > 0 && (
        <ul className="diff-fields">
          {diff.fields.map((field) => (
            <li key={field.field} className="diff-field">
              <span className="diff-field-label">{field.label}</span>
              <span className="diff-old">{field.before}</span>
              <span className="diff-arrow" aria-hidden="true">
                →
              </span>
              <span className="diff-after">{field.after}</span>
            </li>
          ))}
        </ul>
      )}

      {diff.ingredients.some((r) => r.kind !== 'same') && (
        <div className="diff-block">
          <div className="diff-block-heading">Ingredients</div>
          <ul className="diff-list">
            {diff.ingredients.map((row, i) => (
              <IngredientRow key={i} row={row} />
            ))}
          </ul>
        </div>
      )}

      {diff.steps.length > 0 && (
        <div className="diff-block">
          <div className="diff-block-heading">Steps</div>
          <ul className="diff-list">
            {diff.steps.map((change, i) => (
              <StepRow key={i} change={change} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
