/**
 * @file plugins/recipes/src/moveMealPlanEntryTool.ts
 * @stamp 2026-11-18
 * @architectural-role IO Wrapper — moves a planned meal to another date or slot
 * @description
 * "Actually, let's have that Friday" is a move, not a remove plus an add: the entry keeps its id
 * (which is what the shopping rows reference), and nothing about the recipe changes. Addressed by
 * plan_entry_id for the same reason removal is — a name or a date is ambiguous when two meals share
 * one.
 *
 * The target is a *slot*, identified the way add_meal_plan_entry identifies one: the date plus the
 * label's comparison key (mealLabel.ts). If something already occupies it, that meal is displaced,
 * so its shopping goes with it (clearShoppingForEntry.ts) — the same rule as replacing a slot with
 * add_meal_plan_entry. A move onto the slot the entry already occupies is a no-op returning
 * moved: true with nothing replaced.
 *
 * shopping_generated_at travels with the entry unchanged. The meal's ingredients did not change by
 * moving, so a meal that was already shopped for still is; moving it does not deserve a second trip
 * to the shop. It is only cleared when the displaced occupant mattered — never for the mover.
 *
 * @api-declaration
 * createMoveMealPlanEntryTool() — returns the move_meal_plan_entry RegisteredTool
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

interface MoveMealPlanEntryArgs {
  plan_entry_id: string;
  planned_date?: string;
  /** null explicitly clears the label (the implied-dinner default); omitted leaves it as it is. */
  meal_label?: string | null;
}

function isMoveMealPlanEntryArgs(value: unknown): value is MoveMealPlanEntryArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.plan_entry_id !== 'string' || v.plan_entry_id === '') return false;
  if (v.planned_date !== undefined && (typeof v.planned_date !== 'string' || v.planned_date === '')) return false;
  if (v.meal_label !== undefined && v.meal_label !== null && typeof v.meal_label !== 'string') return false;
  // A move has to move somewhere: a date, a slot, or both.
  return v.planned_date !== undefined || v.meal_label !== undefined;
}

export function createMoveMealPlanEntryTool(): RegisteredTool {
  return {
    definition: {
      name: 'move_meal_plan_entry',
      description:
        'Move a planned meal to another date or meal slot (e.g. "move Friday’s dinner to Sunday"). The entry keeps its id. If the target slot already holds another meal, that meal is replaced and its shopping rows are removed with it.',
      parameters: {
        type: 'object',
        properties: {
          plan_entry_id: { type: 'string', description: 'The meal plan entry to move, from get_meal_plan.' },
          planned_date: { type: 'string', description: 'The new date, as YYYY-MM-DD. Omit to keep the current date.' },
          meal_label: {
            type: ['string', 'null'],
            description:
              'The new slot label ("Breakfast", "Lunch"). Omit to keep the current label; pass null to clear it back to the default dinner slot.',
          },
        },
        required: ['plan_entry_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isMoveMealPlanEntryArgs(args)) {
        throw new Error(
          'move_meal_plan_entry requires a plan_entry_id, and at least one of planned_date (YYYY-MM-DD) or meal_label',
        );
      }

      // As in get_meal_plan: ask for text, so a kept date stays "YYYY-MM-DD" for the move form and
      // for weekStart() rather than arriving as an ISO timestamp.
      const [entry] = await ctx.db.query<{
        plan_entry_id: string;
        planned_date: string;
        meal_label: string | null;
        recipe_id: string;
        meal_name: string;
      }>(
        `select mpe.plan_entry_id, to_char(mpe.planned_date, 'YYYY-MM-DD') as planned_date,
                mpe.meal_label, mpe.recipe_id, rm.meal_name
           from meal_plan_entries mpe
           join recipes_meals rm on rm.recipe_id = mpe.recipe_id
          where mpe.plan_entry_id = $1 and mpe.user_id = $2`,
        [args.plan_entry_id, ctx.userId],
      );
      if (!entry) {
        return { moved: false, reason: `no planned meal with id "${args.plan_entry_id}"` };
      }

      const targetDate = args.planned_date ?? entry.planned_date;
      const keepLabel = args.meal_label === undefined;
      const targetLabel = keepLabel ? entry.meal_label : normalizeMealLabel(args.meal_label);

      if (targetDate === entry.planned_date && mealLabelKey(targetLabel) === mealLabelKey(entry.meal_label)) {
        return {
          moved: true,
          planEntryId: entry.plan_entry_id,
          plannedDate: targetDate,
          mealLabel: targetLabel,
          mealName: entry.meal_name,
          replaced: false,
        };
      }

      // Whatever occupies the target slot is displaced, exactly as replanning a slot replaces it.
      const [occupant] = await ctx.db.query<{ plan_entry_id: string; meal_name: string }>(
        `select mpe.plan_entry_id, rm.meal_name
           from meal_plan_entries mpe
           join recipes_meals rm on rm.recipe_id = mpe.recipe_id
          where mpe.user_id = $1 and mpe.planned_date = $2
            and lower(mpe.meal_label) is not distinct from $3
            and mpe.plan_entry_id <> $4`,
        [ctx.userId, targetDate, mealLabelKey(targetLabel), entry.plan_entry_id],
      );

      let displaced: { mealName: string; removedShoppingItems: string[]; keptShoppingItems: string[] } | null = null;
      if (occupant) {
        await ctx.db.query(`delete from meal_plan_entries where plan_entry_id = $1 and user_id = $2`, [
          occupant.plan_entry_id,
          ctx.userId,
        ]);
        const shopping = await clearShoppingForEntry(ctx.db, ctx.userId, {
          planEntryId: occupant.plan_entry_id,
          mealName: occupant.meal_name,
        });
        displaced = {
          mealName: occupant.meal_name,
          removedShoppingItems: shopping.removed,
          keptShoppingItems: shopping.kept,
        };
      }

      await ctx.db.query(
        `update meal_plan_entries set planned_date = $2, meal_label = $3 where plan_entry_id = $1 and user_id = $4`,
        [entry.plan_entry_id, targetDate, targetLabel, ctx.userId],
      );

      return {
        moved: true,
        planEntryId: entry.plan_entry_id,
        plannedDate: targetDate,
        mealLabel: targetLabel,
        mealName: entry.meal_name,
        from: { plannedDate: entry.planned_date, mealLabel: entry.meal_label },
        replaced: displaced !== null,
        replacedMeal: displaced,
      };
    },
  };
}
