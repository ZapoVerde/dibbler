/**
 * @file plugins/recipes/ui/mealPlanNotes.ts
 * @stamp 2026-11-18
 * @architectural-role Pure Function — the "what just happened" line each week remembers
 * @description
 * The meal plan shows one week at a time, and every mutation it offers (remove a meal, clear a day,
 * move a meal, generate shopping) has a consequence worth reporting. Those sentences used to live in
 * one piece of component state, which meant stepping to another week threw them away — and, worse, a
 * move that landed in a different week set its sentence and then navigated, so the navigation erased
 * the very confirmation the move had just earned.
 *
 * The fix is to scope the sentence to the week it describes rather than to the view: a map from the
 * week's Sunday to that week's notes. Stepping weeks no longer touches them, so coming back to a
 * week shows what was last done to it, and a move's sentence survives the jump to where the meal
 * landed.
 *
 * A note is not history and not persisted: each action replaces the note of its own kind, so the
 * line reads as "the last thing that happened here", and a week with nothing to say has no entry at
 * all rather than three empty strings. That also keeps the map from growing one entry per week
 * forever — writing an empty note removes the week.
 *
 * @api-declaration
 * NoteKind — 'removal' | 'move' | 'generate'
 * Notes, NO_NOTES — one week's three lines, and the empty set
 * NotesByWeek — week anchor (a Sunday) → that week's notes
 * notesFor(byWeek, weekAnchor) — that week's notes, or NO_NOTES
 * withNote(byWeek, weekAnchor, kind, text) — the map with one line replaced (or the week removed when
 *   it becomes empty); returns the same map when nothing changed
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type NoteKind = 'removal' | 'move' | 'generate';

export type Notes = Record<NoteKind, string>;

export const NO_NOTES: Notes = { removal: '', move: '', generate: '' };

export type NotesByWeek = Readonly<Record<string, Notes>>;

export function notesFor(byWeek: NotesByWeek, weekAnchor: string): Notes {
  return byWeek[weekAnchor] ?? NO_NOTES;
}

export function withNote(
  byWeek: NotesByWeek,
  weekAnchor: string,
  kind: NoteKind,
  text: string,
): NotesByWeek {
  const trimmed = text.trim();
  const current = byWeek[weekAnchor] ?? NO_NOTES;
  // Same text in the same slot: return the same object so React can skip the render.
  if (current[kind] === trimmed) return byWeek;

  const next: Notes = { ...current, [kind]: trimmed };
  if (next.removal === '' && next.move === '' && next.generate === '') {
    if (byWeek[weekAnchor] === undefined) return byWeek;
    const remaining: Record<string, Notes> = { ...byWeek };
    delete remaining[weekAnchor];
    return remaining;
  }
  return { ...byWeek, [weekAnchor]: next };
}
