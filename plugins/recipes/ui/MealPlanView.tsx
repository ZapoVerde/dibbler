/**
 * @file plugins/recipes/ui/MealPlanView.tsx
 * @stamp 2026-11-18
 * @architectural-role Stateful Owner — owns the visible week, the loaded plan for it, and the add/move drafts
 * @description
 * The /meal-plan route's stateful owner. It reads one week at a time (Sunday to Saturday, the
 * workspace's week), with prev/next buttons that step a whole week so last week and next week are
 * one click away. The week's anchor is a date string, not taps of a counter, so stepping back and
 * forward always lands on the same Sundays.
 *
 * Empty days are rendered. A week whose Tuesday is blank still shows Tuesday, and its heading
 * carries the clear action only when there is something to clear — that is what makes the view
 * readable as a week rather than as a list of things that happen to exist.
 *
 * A planned meal links to the recipe it was planned from — never out to the web. The plan is a
 * date-to-recipe index, so clicking a name asks the shell to open a Recipes tab for that recipe's
 * id (onOpenView with a target): if the recipe is already open somewhere, that tab is focused rather
 * than duplicated. The recipe page is the one place that offers "view original", because the recipe
 * is what carries source_url.
 *
 * Each row also shows the recipe's rating when it has one. That is the point of rating a recipe:
 * Thursday's row saying "1 star" is what stops the same disappointing dinner being planned twice.
 * The score is only read here — the recipe owns it, and a meal is not scored, the dish is.
 *
 * Three mutations are destructive or surprising enough to report what they did:
 *
 *   remove  — one meal, and whatever shopping existed only for it.
 *   clear   — every meal on a day, same rule. This is the action the "always clear the resultant
 *             shopping list" instruction refers to, and it goes through clear_meal_plan_day so the
 *             server, not a client loop, decides what that means.
 *   move    — one meal to another day/slot. Moving onto an occupied slot replaces the occupant, so
 *             that occupant's shopping goes too; the note says whose, because a silent swap is how
 *             an install ends up with the wrong dinner.
 *
 * What each of those reports is stored per week rather than per view (mealPlanNotes.ts): the plan is
 * read one week at a time, so a sentence about week B belongs to week B. That is also what keeps a
 * move's confirmation alive — it is filed against the week the meal landed in, and the view then
 * jumps there, which used to erase the sentence on the way.
 *
 * @api-declaration
 * MealPlanView — the /meal-plan route; takes the API key and renders the week plus its toolbars.
 * @contract
 *   assertions:
 *     purity:          impure (loads the plan and mutates it through api/client)
 *     state_ownership: [visible week anchor, loaded entries, notes per week, add/move drafts, loading/error, generating]
 *     external_io:     [api/client, /v1/timezone]
 */

import { useEffect, useState } from 'react';
import { ApiError, callTool, getTimezone } from '@dibbler/frontend/api/client';
import type {
  AddMealPlanEntryResult,
  ClearMealPlanDayResult,
  MealPlanEntry,
  MoveMealPlanEntryResult,
  RemoveMealPlanEntryResult,
} from './api-types';
import type { GenerateShoppingListResult } from '@dibbler/frontend/api/types';
import type { SummonableType } from '@dibbler/frontend/hooks/useTabs';
import { Button, EmptyState, GroupList, Input, Page, StickyForm, confirmDialog } from '@dibbler/frontend/ui';
import RatingStars from './RatingStars';
import { compactRating, ratingLabel } from './recipeFormat';
import {
  notesFor,
  withNote,
  type NotesByWeek,
  type NoteKind,
} from './mealPlanNotes';
import {
  addDays,
  buildWeekDays,
  formatDateRange,
  formatDayHeading,
  formatWeekLabel,
  groupByDate,
  isoDateInZone,
  shiftWeek,
  weekStart,
} from './mealPlanViewFormat';
import './MealPlanView.css';

interface MealPlanViewProps {
  apiKey: string | null;
  /** Ask the shell to open another destination. Used to jump from a planned meal to its recipe,
   *  as a tab for that recipe's id — so a recipe already open is focused rather than duplicated. */
  onOpenView?: (type: SummonableType, opts?: { target?: string; title?: string }) => void;
}

export default function MealPlanView({ apiKey, onOpenView }: MealPlanViewProps) {
  const [timezone, setTimezone] = useState('UTC');
  /** The Sunday of the visible week. Empty until the deployment zone is known. */
  const [weekAnchor, setWeekAnchor] = useState('');
  const [entries, setEntries] = useState<MealPlanEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Consequence sentences, keyed by the week they describe — see mealPlanNotes.ts for why they are
   *  scoped to a week rather than to the view. */
  const [notesByWeek, setNotesByWeek] = useState<NotesByWeek>({});
  const [generating, setGenerating] = useState(false);

  const [plannedDate, setPlannedDate] = useState('');
  const [mealLabel, setMealLabel] = useState('');
  const [mealName, setMealName] = useState('');

  /** Which entry's move form is open, and its draft date/label. */
  const [movingEntryId, setMovingEntryId] = useState<string | null>(null);
  const [moveDate, setMoveDate] = useState('');
  const [moveLabel, setMoveLabel] = useState('');

  async function reload(anchor: string) {
    if (!anchor) return;
    setLoading(true);
    setError(null);
    try {
      setEntries(
        await callTool<MealPlanEntry[]>(
          'get_meal_plan',
          { start_date: anchor, end_date: addDays(anchor, 6) },
          apiKey,
        ),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load meal plan');
    } finally {
      setLoading(false);
    }
  }

  // Resolve "this week" in the workspace's zone, then read it. The server resolves its own defaults
  // the same way; doing it here too is what lets the slider start on the right Sunday instead of
  // the browser's.
  useEffect(() => {
    (async () => {
      let zone = 'UTC';
      try {
        zone = await getTimezone(apiKey);
      } catch {
        // A failed zone read is not worth blocking the tab on; UTC is the documented fallback.
      }
      setTimezone(zone);
      const anchor = weekStart(isoDateInZone(new Date(), zone));
      setWeekAnchor(anchor);
      setPlannedDate(anchor);
      await reload(anchor);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const today = timezone ? isoDateInZone(new Date(), timezone) : '';
  const isCurrentWeek = weekAnchor !== '' && weekAnchor === weekStart(today);
  const weekLabel = weekAnchor ? formatWeekLabel(weekAnchor) : '';
  const weekDays = weekAnchor ? buildWeekDays(weekAnchor) : [];
  const grouped = groupByDate(entries);
  /** What was last done to the week on screen. Reading it from the map, rather than from one view-wide
   *  slot, is what makes a note survive stepping away and back. */
  const notes = notesFor(notesByWeek, weekAnchor);

  function setNote(weekAnchorDate: string, kind: NoteKind, text: string) {
    setNotesByWeek((current) => withNote(current, weekAnchorDate, kind, text));
  }

  async function goToWeek(anchor: string) {
    setWeekAnchor(anchor);
    setMovingEntryId(null);
    // Notes are per week now, so navigation no longer clears them — the week we are leaving keeps
    // its own sentence, and the week we arrive at shows what was last done to it.
    // The add form is pinned to the visible week, so its date follows the slider rather than
    // silently pointing at a week that is no longer on screen.
    setPlannedDate(anchor);
    await reload(anchor);
  }

  function noteFor(result: { removedShoppingItems?: string[]; keptShoppingItems?: string[] }): string {
    const removed = result.removedShoppingItems?.length ?? 0;
    const kept = result.keptShoppingItems?.length ?? 0;
    return [
      removed > 0 ? `removed ${removed} shopping item(s) only that meal needed` : null,
      kept > 0 ? `kept ${kept} another meal still needs` : null,
    ]
      .filter(Boolean)
      .join('; ');
  }

  async function addEntry() {
    if (!plannedDate || !mealName.trim()) return;
    setError(null);
    try {
      const result = await callTool<AddMealPlanEntryResult>(
        'add_meal_plan_entry',
        { meal_name: mealName.trim(), planned_date: plannedDate, meal_label: mealLabel.trim() || undefined },
        apiKey,
      );
      if (!result.planned) {
        setError(result.reason);
        return;
      }
      setMealName('');
      setNote(
        weekAnchor,
        'removal',
        result.replaced && result.replacedMealName
          ? `replaced “${result.replacedMealName}” in that slot — ${noteFor(result) || 'no shopping to clear'}`
          : '',
      );
      await reload(weekAnchor);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add meal plan entry');
    }
  }

  async function removeEntry(entry: MealPlanEntry) {
    if (
      !(await confirmDialog({
        title: `Remove “${entry.mealName}”?`,
        body: `It comes off ${formatDayHeading(entry.plannedDate)}, and its shopping with it.`,
        confirmLabel: 'Remove',
        danger: true,
      }))
    )
      return;
    setError(null);
    try {
      const result = await callTool<RemoveMealPlanEntryResult>(
        'remove_meal_plan_entry',
        { plan_entry_id: entry.planEntryId },
        apiKey,
      );
      setNote(weekAnchor, 'removal', noteFor(result) || `removed “${entry.mealName}”`);
      await reload(weekAnchor);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to remove meal plan entry');
    }
  }

  async function clearDay(date: string, dayEntries: MealPlanEntry[]) {
    const names = dayEntries.map((entry) => entry.mealName).join(', ');
    if (
      !(await confirmDialog({
        title: `Clear ${formatDayHeading(date)}?`,
        body: `${names}. Their shopping comes off the list too, except anything another meal still needs.`,
        confirmLabel: 'Clear day',
        danger: true,
      }))
    )
      return;
    setError(null);
    try {
      const result = await callTool<ClearMealPlanDayResult>(
        'clear_meal_plan_day',
        { planned_date: date },
        apiKey,
      );
      setNote(weekAnchor, 'removal', noteFor(result) || `cleared ${result.cleared} meal(s)`);
      await reload(weekAnchor);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to clear the day');
    }
  }

  function startMove(entry: MealPlanEntry) {
    setMovingEntryId(entry.planEntryId);
    setMoveDate(entry.plannedDate);
    setMoveLabel(entry.mealLabel ?? '');
  }

  async function moveEntry(entry: MealPlanEntry) {
    if (!moveDate) return;
    setError(null);
    try {
      const result = await callTool<MoveMealPlanEntryResult>(
        'move_meal_plan_entry',
        {
          plan_entry_id: entry.planEntryId,
          planned_date: moveDate,
          // Omitted keeps the label; an empty box clears it back to the implied-dinner slot.
          meal_label: moveLabel.trim() === '' ? null : moveLabel.trim(),
        },
        apiKey,
      );
      if (!result.moved) {
        setError(result.reason);
        return;
      }
      setMovingEntryId(null);
      const displaced = result.replacedMeal;
      const movedTo = formatDayHeading(result.plannedDate);
      // The sentence belongs to the week the meal landed in — that is the week whose content
      // changed, and the one the view jumps to. Storing it there (rather than in a single view-wide
      // slot) is also what stops the jump from erasing it, which is what used to happen.
      setNote(
        weekStart(result.plannedDate),
        'move',
        displaced
          ? `moved “${entry.mealName}” to ${movedTo}; it replaced “${displaced.mealName}”${
              noteFor(displaced) ? ` — ${noteFor(displaced)}` : ''
            }`
          : `moved “${entry.mealName}” to ${movedTo}`,
      );
      // A move can leave the visible week, so follow it rather than showing a week it is no longer in.
      const targetAnchor = weekStart(result.plannedDate);
      if (targetAnchor === weekAnchor) await reload(weekAnchor);
      else await goToWeek(targetAnchor);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to move meal plan entry');
    }
  }

  async function generateShoppingList() {
    setGenerating(true);
    setError(null);
    // The run covers the next seven days, which is not tied to the visible week, so the sentence is
    // filed against the week the person was looking at when they pressed the button — it describes
    // what they just did, and the dates in the text say which days it actually covered.
    setNote(weekAnchor, 'generate', '');
    // Shop the week ahead, not the visible plan week. The two are different windows on purpose:
    // someone shopping on Saturday for Sunday-to-Wednesday is inside next week's plan, and the
    // server's rolling seven days is what covers it. Sending the visible week instead would shop
    // the wrong dates whenever the tab is not on this week.
    try {
      const result = await callTool<GenerateShoppingListResult>(
        'generate_shopping_list_from_meal_plan',
        {},
        apiKey,
      );
      setNote(
        weekAnchor,
        'generate',
        [
          `added ${result.itemsAdded.length} item(s) to “${result.listName}” for ${formatDateRange(result.range.from, result.range.to)}`,
          result.itemsSkipped.length > 0 ? `skipped ${result.itemsSkipped.length} already pending` : null,
          result.mealsAlreadyGenerated.length > 0
            ? `${result.mealsAlreadyGenerated.length} meal(s) already shopped for`
            : null,
          result.mealsWithErrors.length > 0
            ? `could not read the ingredients for ${result.mealsWithErrors.join(', ')}`
            : null,
          result.mealsWithoutServings.length > 0
            ? `${result.mealsWithoutServings.join(', ')} has no serving count, so contributed nothing`
            : null,
        ]
          .filter(Boolean)
          .join('; '),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to generate shopping list');
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Page>
      {error && <div className="error-banner">{error}</div>}

      <div className="mealplan-week">
        <Button
          variant="icon"
          aria-label="Previous week"
          title="Previous week"
          onClick={() => goToWeek(shiftWeek(weekAnchor, -1))}
          disabled={!weekAnchor}
        >
          ‹
        </Button>
        <div className="mealplan-week-label">
          {/* The word a person uses for the week they are looking at, not only the dates. */}
          {isCurrentWeek ? 'This week · ' : null}
          <span>{weekLabel}</span>
        </div>
        <Button
          variant="icon"
          aria-label="Next week"
          title="Next week"
          onClick={() => goToWeek(shiftWeek(weekAnchor, 1))}
          disabled={!weekAnchor}
        >
          ›
        </Button>
        {!isCurrentWeek && (
          <Button variant="quiet" size="sm" onClick={() => goToWeek(weekStart(today))} disabled={!today}>
            Today
          </Button>
        )}
      </div>

      <div className="mealplan-toolbar">
        <Button onClick={generateShoppingList} disabled={generating || !weekAnchor}>
          Generate shopping list for the next 7 days
        </Button>
        {notes.generate && <span className="mealplan-note">{notes.generate}</span>}
      </div>

      {notes.removal && <p className="mealplan-note">{notes.removal}</p>}
      {notes.move && <p className="mealplan-note">{notes.move}</p>}

      {loading && entries.length === 0 && <EmptyState>Loading…</EmptyState>}

      {!loading &&
        weekDays.map((date) => {
          const dayEntries = grouped.get(date) ?? [];
          const isToday = date === today;
          return (
            <section key={date} className={`day-group${isToday ? ' mealplan-today' : ''}`}>
              <div className="mealplan-day-heading">
                <span className="mealplan-day-name">
                  {formatDayHeading(date)}
                  {isToday && <span className="mealplan-today-badge">today</span>}
                </span>
                {dayEntries.length > 0 && (
                  <button
                    type="button"
                    className="mealplan-day-clear"
                    title="Clear this day"
                    onClick={() => clearDay(date, dayEntries)}
                  >
                    clear
                  </button>
                )}
              </div>
              {dayEntries.length === 0 ? (
                // Clicking the empty row aims the add form at that day — the shortest path from
                // "Tuesday is blank" to "plan something for Tuesday".
                <button type="button" className="mealplan-empty-day" onClick={() => setPlannedDate(date)}>
                  Nothing planned — add something
                </button>
              ) : (
                <GroupList className="group-list--spaced">
                  {dayEntries.map((entry) => (
                    <li key={entry.planEntryId} className="mealplan-entry">
                      <span className="mealplan-entry-name">
                        {entry.mealLabel && <span className="meal-label">{entry.mealLabel}: </span>}
                        <button
                          type="button"
                          className="mealplan-recipe-link"
                          title={`Open ${entry.mealName}`}
                          onClick={() =>
                            onOpenView?.('recipes', { target: entry.recipeId, title: entry.mealName })
                          }
                        >
                          {entry.mealName}
                        </button>
                        {entry.targetServings !== null && (
                          <span className="meal-label"> · serves {entry.targetServings}</span>
                        )}
                        {/* The recipe's score, where the week's decision is made. A 1-2 star recipe
                            already on the plan is the thing worth noticing; an unrated one says
                            nothing, because "not scored" is not a warning.

                            Five glyphs when there is room, "3★" when there is not: on a phone the row
                            already holds a name, a serving count and two actions, and the hollow stars
                            are the widest thing that is not information. The breakpoint is CSS, not a
                            second media subscription — this is display, and the same glyphs are what
                            a screen reader hears either way. */}
                        {entry.rating !== null && (
                          <span
                            className={`mealplan-rating${entry.rating <= 2 ? ' is-low' : ''}`}
                            title={`Rated ${ratingLabel(entry.rating)}`}
                          >
                            {' '}
                            <span className="mealplan-rating-wide">
                              <RatingStars value={entry.rating} size={0.8} />
                            </span>
                            <span className="mealplan-rating-narrow" aria-hidden="true">
                              {compactRating(entry.rating)}
                            </span>
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="mealplan-action"
                        aria-label={`Move ${entry.mealName}`}
                        title="Move to another day"
                        onClick={() => (movingEntryId === entry.planEntryId ? setMovingEntryId(null) : startMove(entry))}
                      >
                        ⇄
                      </button>
                      <button
                        type="button"
                        className="mealplan-delete"
                        aria-label={`Remove ${entry.mealName}`}
                        title="Remove from meal plan"
                        onClick={() => removeEntry(entry)}
                      >
                        ✕
                      </button>
                      {movingEntryId === entry.planEntryId && (
                        <div className="mealplan-move">
                          <Input
                            type="date"
                            value={moveDate}
                            onChange={(e) => setMoveDate(e.target.value)}
                            aria-label="Move to date"
                          />
                          <Input
                            value={moveLabel}
                            onChange={(e) => setMoveLabel(e.target.value)}
                            placeholder="Label (blank = dinner)"
                            aria-label="Slot label"
                          />
                          <Button type="button" size="sm" variant="create" onClick={() => moveEntry(entry)}>
                            Move
                          </Button>
                          <Button type="button" size="sm" variant="quiet" onClick={() => setMovingEntryId(null)}>
                            Cancel
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </GroupList>
              )}
            </section>
          );
        })}

      <StickyForm
        wrap
        onSubmit={(e) => {
          e.preventDefault();
          addEntry();
        }}
      >
        <Input
          type="date"
          value={plannedDate}
          min={weekDays[0]}
          max={weekDays[6]}
          onChange={(e) => setPlannedDate(e.target.value)}
          required
        />
        <Input
          value={mealLabel}
          onChange={(e) => setMealLabel(e.target.value)}
          placeholder="Label (e.g. dinner)"
        />
        <Input value={mealName} onChange={(e) => setMealName(e.target.value)} placeholder="Recipe / meal name" />
        <Button type="submit" variant="create">
          Add
        </Button>
      </StickyForm>
    </Page>
  );
}
