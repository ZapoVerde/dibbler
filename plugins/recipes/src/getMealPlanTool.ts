/**
 * @file plugins/recipes/src/getMealPlanTool.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — reads the planned meals for a date range
 * @description
 * start_date/end_date default to the workspace's current week, Sunday to Saturday (planRange.ts),
 * so "what's the plan this week" needs no dates from the caller and means the same seven days the
 * Meal Plans tab shows. The defaults are resolved in workspace_timezone, not the server's clock: a
 * UTC server would otherwise flip to tomorrow hours before the deployment does, hiding the meals it
 * is about to cook.
 *
 * Each row carries recipe_id, which is the only pointer a planned meal has: a meal plan entry is a
 * recipe placed on a date, so the plan links to Dibbler's own recipe, never out to the web.
 * source_url is the recipe's, and belongs to get_recipe — the Recipes view is where an install
 * opens the original page. Returning it here too made two views own the same outbound link.
 *
 * `rating` and `isFavorite` do ride along. The plan is where an install decides what to cook, so
 * seeing "we scored this 1 star last time" on Thursday's row is the point — but they are the
 * recipe's fields, read here, never written here: rating a meal is a recipe edit made on the recipe,
 * not a property of the day it happens to be planned for.
 *
 * @api-declaration
 * createGetMealPlanTool(settings) — returns the get_meal_plan RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session; reads workspace_timezone live)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), orchestrator_settings (via settings)]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { resolvePlanRange, type PlanRangeArgs } from './planRange.js';

type OrchestratorSettingsStore = PluginDeps['settings'];

const DEFAULT_TIMEZONE = 'UTC'; // same safe default the calendar plugin uses when the setting is unset

function isGetMealPlanArgs(value: unknown): value is PlanRangeArgs {
  if (typeof value !== 'object' || value === null) return true;
  const v = value as Record<string, unknown>;
  return (v.start_date === undefined || typeof v.start_date === 'string') && (v.end_date === undefined || typeof v.end_date === 'string');
}

export function createGetMealPlanTool(settings: OrchestratorSettingsStore): RegisteredTool {
  return {
    definition: {
      name: 'get_meal_plan',
      description:
        'List planned meals within a date range. Each entry has recipe_id, which addresses the recipe in the library (use get_recipe for its ingredients, instructions or source page). Defaults to the deployment’s current week, Sunday to Saturday, if no dates are given.',
      parameters: {
        type: 'object',
        properties: {
          start_date: { type: 'string', description: 'Range start, as YYYY-MM-DD. Defaults to the Sunday of the deployment’s current week.' },
          end_date: { type: 'string', description: 'Range end, as YYYY-MM-DD. Defaults to six days after start.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetMealPlanArgs(args)) {
        throw new Error('get_meal_plan: start_date/end_date, if given, must be strings (YYYY-MM-DD)');
      }
      const timezone = (await settings.get('workspace_timezone')) ?? DEFAULT_TIMEZONE;
      const { startDate, endDate } = resolvePlanRange(args as PlanRangeArgs, timezone);

      // planned_date is asked for as text, not as the driver's Date: node-postgres parses a DATE
      // into a JS Date at local midnight, which JSON writes as "2026-11-19T00:00:00.000Z". The
      // week view keys its days as plain Y-M-D strings, so a timestamp never matched a day and every
      // day rendered empty. target_servings is numeric and comes back as a string for the same
      // driver reason; the declared type says number, so cast it here too.
      const rows = await ctx.db.query<{
        plan_entry_id: string;
        planned_date: string;
        meal_label: string | null;
        meal_name: string;
        recipe_id: string;
        target_servings: number | null;
        rating: number | null;
        is_favorite: boolean;
      }>(
        `select mpe.plan_entry_id, to_char(mpe.planned_date, 'YYYY-MM-DD') as planned_date,
                mpe.meal_label, rm.meal_name, rm.recipe_id, rm.rating, rm.is_favorite,
                mpe.target_servings::float8 as target_servings
         from meal_plan_entries mpe
         join recipes_meals rm on rm.recipe_id = mpe.recipe_id
         where mpe.user_id = $1 and mpe.planned_date between $2 and $3
         order by mpe.planned_date, mpe.meal_label nulls first`,
        [ctx.userId, startDate, endDate],
      );

      return rows.map((r) => ({
        planEntryId: r.plan_entry_id,
        plannedDate: r.planned_date,
        mealLabel: r.meal_label,
        mealName: r.meal_name,
        recipeId: r.recipe_id,
        targetServings: r.target_servings,
        // The recipe's own fields, read for the plan's benefit. Never written from here — see the
        // preamble.
        rating: r.rating,
        isFavorite: r.is_favorite,
      }));
    },
  };
}
