/**
 * @file frontend/src/components/notes/noteEditorModel.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — projects a note's reminder timestamp onto a date-input value
 * @description
 * The derivation half of the note editor. `toDateInputValue` converts the stored `reminderAt`
 * instant (an ISO string, or null when the note has no reminder) into the `YYYY-MM-DD` string an
 * `<input type="date">` expects, and into the empty string when there is no reminder.
 *
 * It slices the stored text rather than constructing a `Date`, so the calendar day the note holds
 * is never shifted by the browser's local timezone. The reminder is a wall-clock instant the note
 * owns; re-interpreting it in the viewer's timezone would silently move a date for anyone west of
 * the deployment. The function owns no state and performs no IO.
 *
 * @api-declaration
 *   toDateInputValue(iso) — the first ten characters of an ISO timestamp (its calendar date), or ''
 *     when `iso` is null.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
export function toDateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}
