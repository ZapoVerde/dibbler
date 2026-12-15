/**
 * @file plugins/recipes/src/removeMealPlanEntryTool.ts
 * @stamp 2026-11-18
 * @architectural-role IO Wrapper — removes a planned meal from a date, and its shopping rows
 * @description
 * The removal counterpart to add_meal_plan_entry. add_meal_plan_entry upserts on
 * (user_id, planned_date, meal_label) — but removal is addressed by plan_entry_id (returned by
 * get_meal_plan) rather than by the natural key, so an ambiguous "remove Thursday's dinner" can
 * never delete the wrong row when an install has deliberately planned two things for the same
 * date/label. A nonexistent or another user's id is a soft no-op ({ deleted: false }), mirroring
 * delete_recipe's handling of a missing recipe — deleting a plan entry is idempotent, not an
 * error worth throwing.
 *
 * **The shopping list follows the plan.** Whatever happens to a meal happens to the shopping it
 * produced, or the list quietly keeps telling an install to buy food for a dinner it cancelled.
 * clearShoppingForEntry.ts holds that sequence, shared with move_meal_plan_entry (which removes the
 * occupant of a slot it is moving onto) and with clearing a whole day.
 *
 * @api-declaration
 * createRemoveMealPlanEntryTool() — returns the remove_meal_plan_entry RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { clearShoppingForEntry } from './clearShoppingForEntry.js';

function isRemoveMealPlanEntryArgs(value: unknown): value is { plan_entry_id: string } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.plan_entry_id === 'string' && v.plan_entry_id !== '';
}

export function createRemoveMealPlanEntryTool(): RegisteredTool {
  return {
    definition: {
      name: 'remove_meal_plan_entry',
      description:
        'Remove a planned meal from the meal plan by plan_entry_id (from get_meal_plan). Shopping rows that existed only for that meal are removed with it; rows another meal still needs stay on the list. Deleting a nonexistent or already-removed entry is a no-op, not an error.',
      parameters: {
        type: 'object',
        properties: {
          plan_entry_id: { type: 'string', description: 'The meal plan entry to remove, from get_meal_plan.' },
        },
        required: ['plan_entry_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isRemoveMealPlanEntryArgs(args)) {
        throw new Error('remove_meal_plan_entry requires a plan_entry_id: string argument');
      }

      const [row] = await ctx.db.query<{
        plan_entry_id: string;
        planned_date: string;
        meal_label: string | null;
        meal_name: string;
        shopping_generated_at: string | null;
      }>(
        `delete from meal_plan_entries mpe
          using recipes_meals rm
          where mpe.recipe_id = rm.recipe_id
            and mpe.plan_entry_id = $1 and mpe.user_id = $2
          returning mpe.plan_entry_id, to_char(mpe.planned_date, 'YYYY-MM-DD') as planned_date,
                    mpe.meal_label, rm.meal_name, mpe.shopping_generated_at`,
        [args.plan_entry_id, ctx.userId],
      );

      if (!row) {
        return { deleted: false, planEntryId: args.plan_entry_id };
      }

      const shopping = await clearShoppingForEntry(ctx.db, ctx.userId, {
        planEntryId: row.plan_entry_id,
        mealName: row.meal_name,
      });

      return {
        deleted: true,
        planEntryId: row.plan_entry_id,
        plannedDate: row.planned_date,
        mealLabel: row.meal_label,
        mealName: row.meal_name,
        wasGenerated: row.shopping_generated_at !== null,
        removedShoppingItems: shopping.removed,
        keptShoppingItems: shopping.kept,
      };
    },
  };
}
