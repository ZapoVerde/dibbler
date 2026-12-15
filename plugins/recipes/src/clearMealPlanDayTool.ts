/**
 * @file plugins/recipes/src/clearMealPlanDayTool.ts
 * @stamp 2026-11-18
 * @architectural-role IO Wrapper — clears every planned meal on one date
 * @description
 * The meal-plan view's per-day "Clear" action. It exists as its own tool rather than an N-call loop
 * around remove_meal_plan_entry for one reason: the shopping list. Clearing a date has to take the
 * shopping for every meal on it, and doing that as a client-side loop would leave the list wrong if
 * the second call failed after the first succeeded. One call, one transaction's worth of work, one
 * report.
 *
 * A date with several slots (Christmas: breakfast and lunch, no dinner) clears all of them — the
 * button says "clear this day", not "clear dinner". Passing a label narrows it to one slot, which
 * is what a future per-slot clear would need and costs nothing to support now.
 *
 * Nothing is deleted that a person has already ticked off the shopping list: those rows are a record
 * of what was bought (clearShoppingForEntry.ts).
 *
 * @api-declaration
 * createClearMealPlanDayTool() — returns the clear_meal_plan_day RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { clearShoppingForEntry } from './clearShoppingForEntry.js';
import { mealLabelKey, normalizeMealLabel } from './mealLabel.js';

interface ClearMealPlanDayArgs {
  planned_date: string;
  meal_label?: string;
}

function isClearMealPlanDayArgs(value: unknown): value is ClearMealPlanDayArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.planned_date === 'string' &&
    v.planned_date !== '' &&
    (v.meal_label === undefined || typeof v.meal_label === 'string')
  );
}

export function createClearMealPlanDayTool(): RegisteredTool {
  return {
    definition: {
      name: 'clear_meal_plan_day',
      description:
        'Remove every meal planned on one date (or one slot on it, when meal_label is given). Shopping rows those meals produced are cleared with them; rows another meal still needs stay. Reports what was removed.',
      parameters: {
        type: 'object',
        properties: {
          planned_date: { type: 'string', description: 'The date to clear, as YYYY-MM-DD.' },
          meal_label: {
            type: 'string',
            description: 'Optional: only clear this slot ("Breakfast", "Lunch"). Omit to clear the whole day.',
          },
        },
        required: ['planned_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isClearMealPlanDayArgs(args)) {
        throw new Error('clear_meal_plan_day requires planned_date (YYYY-MM-DD), and meal_label if given must be a string');
      }
      const label = normalizeMealLabel(args.meal_label);
      const onlySlot = args.meal_label !== undefined;

      const doomed = await ctx.db.query<{
        plan_entry_id: string;
        meal_label: string | null;
        meal_name: string;
        shopping_generated_at: string | null;
      }>(
        `delete from meal_plan_entries mpe
           using recipes_meals rm
          where mpe.recipe_id = rm.recipe_id
            and mpe.user_id = $1
            and mpe.planned_date = $2
            and ($3::boolean is false or lower(mpe.meal_label) is not distinct from $4)
          returning mpe.plan_entry_id, mpe.meal_label, rm.meal_name, mpe.shopping_generated_at`,
        [ctx.userId, args.planned_date, onlySlot, mealLabelKey(label)],
      );

      const removedShoppingItems: string[] = [];
      const keptShoppingItems: string[] = [];
      for (const entry of doomed) {
        const shopping = await clearShoppingForEntry(ctx.db, ctx.userId, {
          planEntryId: entry.plan_entry_id,
          mealName: entry.meal_name,
        });
        for (const name of shopping.removed) if (!removedShoppingItems.includes(name)) removedShoppingItems.push(name);
        for (const name of shopping.kept) if (!keptShoppingItems.includes(name)) keptShoppingItems.push(name);
      }

      return {
        cleared: doomed.length,
        plannedDate: args.planned_date,
        meals: doomed.map((entry) => ({
          planEntryId: entry.plan_entry_id,
          mealLabel: entry.meal_label,
          mealName: entry.meal_name,
          wasGenerated: entry.shopping_generated_at !== null,
        })),
        // A row both removed and kept (two entries sharing one product) nets to kept: it is still
        // on the list, and reporting it as removed would be a lie about what the person will see.
        removedShoppingItems: removedShoppingItems.filter((name) => !keptShoppingItems.includes(name)),
        keptShoppingItems,
      };
    },
  };
}
