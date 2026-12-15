/**
 * @file plugins/recipes/ui/recipeVersionDiff.ts
 * @stamp 2026-12-01
 * @architectural-role Pure Function — what changed between two recipe versions, as readable lines
 * @description
 * The diff a phone can read. A code diff (unified `+`/`-` gutters, or two side-by-side columns) is
 * built for a 120-column monospace window; at 375px it either scrolls horizontally or wraps out of
 * alignment, and the gutters cost width that the text needs. So this module produces a *shape*, and
 * the view renders it without gutters: old text struck and dimmed, new text in normal weight, on one
 * line where both fit.
 *
 * The shape is deliberately opinionated about what is worth showing:
 *
 *  - **Ingredients show the whole list**, changed lines marked in place. Proportion is the message:
 *    eight of nine lines unchanged means "same dish, one tweak", which a changes-only view cannot
 *    convey. The list is short, so the context is cheap.
 *  - **Steps show only the ones that changed.** A step is self-contained, so one changed sentence
 *    reads fine alone; showing all twelve to highlight one is noise.
 *  - **Scalar fields appear only when they differ** (name, tags, times, servings).
 *
 * A "changed" line is a removed line and an added line that sit next to each other in the edit, and
 * pairing them is what produces "2 carrots → 3 carrots" rather than two separate rows saying "removed
 * 2 carrots" and "added 3 carrots". Pure add and pure remove stay as they are, which is honest: a
 * genuinely new ingredient is not a modification of an old one.
 *
 * @api-declaration
 *   diffSnapshots(before, after) — the whole comparison: ingredient rows, changed steps, scalar fields
 *   countChanges(diff) — how many changes, for the "3 changes" disclosure label
 *   DiffRow, StepChange, FieldChange, SnapshotDiff — the shapes the view renders
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { RecipeVersionSnapshot as RecipeSnapshot } from './api-types';

/** One ingredient line's fate. `changed` carries both sides so the view draws one row. */
export type DiffRow =
  | { kind: 'same'; text: string }
  | { kind: 'added'; text: string }
  | { kind: 'removed'; text: string }
  | { kind: 'changed'; before: string; after: string };

export interface StepChange {
  /** Where the step sits in the new version, 1-based, or null when it was removed entirely. */
  position: number | null;
  before: string | null;
  after: string | null;
  /** The section heading the step belongs to, when the instructions are grouped. */
  section: string | null;
}

export interface FieldChange {
  field: 'name' | 'prepTime' | 'cookTime' | 'servings' | 'tags';
  label: string;
  before: string;
  after: string;
}

export interface SnapshotDiff {
  ingredients: DiffRow[];
  steps: StepChange[];
  fields: FieldChange[];
}

/** A snapshot as the diff needs it: instructions flattened, because a step's section is decoration
 *  around the sentence and the sentence is what changed. */
function flattenSteps(instructions: RecipeSnapshot['instructions']): { text: string; section: string | null }[] {
  const out: { text: string; section: string | null }[] = [];
  for (const entry of instructions) {
    if (typeof entry === 'string') out.push({ text: entry, section: null });
    else for (const step of entry.steps) out.push({ text: step, section: entry.section });
  }
  return out;
}

/**
 * Longest-common-subsequence over lines, returning ops in order. O(n·m) over ingredient lists of tens
 * of lines, which is nothing, and it is the only way to tell "one line changed" apart from "everything
 * shifted by one".
 */
function lcsOps(before: readonly string[], after: readonly string[]): ('same' | 'removed' | 'added')[] {
  const n = before.length;
  const m = after.length;
  // dp[i][j] = LCS length of before[i..] and after[j..]
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] = before[i] === after[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const ops: ('same' | 'removed' | 'added')[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      ops.push('same');
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push('removed');
      i += 1;
    } else {
      ops.push('added');
      j += 1;
    }
  }
  while (i < n) {
    ops.push('removed');
    i += 1;
  }
  while (j < m) {
    ops.push('added');
    j += 1;
  }
  return ops;
}

/**
 * Turn op codes into rows, pairing a removed line with the added line that follows it. The pairing is
 * what makes the interesting case read as a change instead of two rows: "2 carrots" removed then
 * "3 carrots" added is one row saying both.
 */
function rowsFromOps(before: readonly string[], after: readonly string[], ops: readonly ('same' | 'removed' | 'added')[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  let pendingRemoved: string | null = null;

  for (const op of ops) {
    if (op === 'same') {
      if (pendingRemoved !== null) {
        rows.push({ kind: 'removed', text: pendingRemoved });
        pendingRemoved = null;
      }
      rows.push({ kind: 'same', text: before[i]! });
      i += 1;
      j += 1;
    } else if (op === 'removed') {
      if (pendingRemoved !== null) rows.push({ kind: 'removed', text: pendingRemoved });
      pendingRemoved = before[i]!;
      i += 1;
    } else {
      // An addition directly after a removal is the same line rewritten.
      if (pendingRemoved !== null) {
        rows.push({ kind: 'changed', before: pendingRemoved, after: after[j]! });
        pendingRemoved = null;
      } else {
        rows.push({ kind: 'added', text: after[j]! });
      }
      j += 1;
    }
  }
  if (pendingRemoved !== null) rows.push({ kind: 'removed', text: pendingRemoved });
  return rows;
}

/** Steps are diffed the same way, then only the non-`same` ones are kept. */
function stepChanges(before: RecipeSnapshot['instructions'], after: RecipeSnapshot['instructions']): StepChange[] {
  const a = flattenSteps(before);
  const b = flattenSteps(after);
  const ops = lcsOps(
    a.map((s) => s.text),
    b.map((s) => s.text),
  );
  const changes: StepChange[] = [];
  let i = 0;
  let j = 0;
  let pending: { text: string; section: string | null } | null = null;

  for (const op of ops) {
    if (op === 'same') {
      if (pending) {
        changes.push({ position: null, before: pending.text, after: null, section: pending.section });
        pending = null;
      }
      i += 1;
      j += 1;
    } else if (op === 'removed') {
      if (pending) changes.push({ position: null, before: pending.text, after: null, section: pending.section });
      pending = a[i]!;
      i += 1;
    } else {
      if (pending) {
        changes.push({ position: j + 1, before: pending.text, after: b[j]!.text, section: b[j]!.section });
        pending = null;
      } else {
        changes.push({ position: j + 1, before: null, after: b[j]!.text, section: b[j]!.section });
      }
      j += 1;
    }
  }
  if (pending) changes.push({ position: null, before: pending.text, after: null, section: pending.section });
  return changes;
}

function fieldChanges(before: RecipeSnapshot, after: RecipeSnapshot, nameBefore?: string, nameAfter?: string): FieldChange[] {
  const fields: FieldChange[] = [];
  const show = (field: FieldChange['field'], label: string, a: string | null, b: string | null) => {
    if ((a ?? '') === (b ?? '')) return;
    fields.push({ field, label, before: a ?? '(none)', after: b ?? '(none)' });
  };
  if (nameBefore !== undefined || nameAfter !== undefined) {
    show('name', 'Name', nameBefore ?? null, nameAfter ?? null);
  }
  show('prepTime', 'Prep time', before.prepTime, after.prepTime);
  show('cookTime', 'Cook time', before.cookTime, after.cookTime);
  show('servings', 'Servings', before.servings, after.servings);
  if (before.tags.join('\u0000') !== after.tags.join('\u0000')) {
    fields.push({
      field: 'tags',
      label: 'Tags',
      before: before.tags.length > 0 ? before.tags.join(', ') : '(none)',
      after: after.tags.length > 0 ? after.tags.join(', ') : '(none)',
    });
  }
  return fields;
}

export function diffSnapshots(
  before: RecipeSnapshot,
  after: RecipeSnapshot,
  names?: { before?: string; after?: string },
): SnapshotDiff {
  const ops = lcsOps(before.ingredients, after.ingredients);
  return {
    ingredients: rowsFromOps(before.ingredients, after.ingredients, ops),
    steps: stepChanges(before.instructions, after.instructions),
    fields: fieldChanges(before, after, names?.before, names?.after),
  };
}

/** How many changes, for the disclosure label. A changed line counts once — the person is counting
 *  things that differ, not rows on screen. */
export function countChanges(diff: SnapshotDiff): number {
  const ingredientChanges = diff.ingredients.filter((row) => row.kind !== 'same').length;
  return ingredientChanges + diff.steps.length + diff.fields.length;
}

/** The first line of a note, for a list row that has no room for more. */
export function firstLine(text: string | null): string {
  if (!text) return '';
  return text.split('\n')[0]!.trim();
}
