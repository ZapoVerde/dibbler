/**
 * @file plugins/recipes/src/getRecipesTool.ts
 * @stamp 2026-07-23
 * @architectural-role IO Wrapper — lists a user's recipe library
 * @description
 * Summary rows only (no ingredients/instructions) — this is what the reasoning LLM calls to see
 * "what recipes do I have" before deciding what to plan or answer a question, not a per-recipe
 * detail view (that's get_recipe). Optional tag filter narrows it (e.g. "quick dinner options").
 *
 * No ORDER BY decision lives in the view: rows come back name-sorted for a chat caller, and the
 * landing board re-sorts client-side because it also has to filter and count tags over the same
 * rows. `createdAt` (a Y-M-D day, `to_char`ed the same way get_meal_plan returns planned dates) is
 * what its "Newest" sort needs and nothing else does. `rating` (1-5, or null when unrated) rides
 * along so the board can sort and filter by it without a second read; it is distinct from
 * `isFavorite`, which is the quick star rather than the considered score.
 *
 * @api-declaration
 * createGetRecipesTool() — returns the get_recipes RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface GetRecipesArgs {
  tag?: string;
}

function isGetRecipesArgs(value: unknown): value is GetRecipesArgs {
  if (typeof value !== 'object' || value === null) return true; // no args is valid ({} handled below)
  const v = value as Record<string, unknown>;
  return v.tag === undefined || typeof v.tag === 'string';
}

export function createGetRecipesTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_recipes',
      description: 'List recipes in the recipe library, optionally filtered by tag (cuisine/category).',
      parameters: {
        type: 'object',
        properties: {
          tag: { type: 'string', description: 'Only return recipes with this tag (case-insensitive).' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetRecipesArgs(args)) {
        throw new Error('get_recipes: tag, if given, must be a string');
      }
      const tag = (args as GetRecipesArgs).tag;

      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        tags: string[];
        prep_time: string | null;
        cook_time: string | null;
        servings: string | null;
        base_servings: number | null;
        is_favorite: boolean;
        rating: number | null;
        created_on: string;
      }>(
        tag
          ? `select recipe_id, meal_name, tags, prep_time, cook_time, servings, base_servings, is_favorite, rating,
                    to_char(created_at, 'YYYY-MM-DD') as created_on
             from recipes_meals
             where user_id = $1 and exists (select 1 from unnest(tags) t where lower(t) = lower($2))
             order by meal_name`
          : `select recipe_id, meal_name, tags, prep_time, cook_time, servings, base_servings, is_favorite, rating,
                    to_char(created_at, 'YYYY-MM-DD') as created_on
             from recipes_meals
             where user_id = $1 order by meal_name`,
        tag ? [ctx.userId, tag] : [ctx.userId],
      );

      return rows.map((r) => ({
        recipeId: r.recipe_id,
        mealName: r.meal_name,
        tags: r.tags,
        prepTime: r.prep_time,
        cookTime: r.cook_time,
        servings: r.servings,
        baseServings: r.base_servings,
        isFavorite: r.is_favorite,
        // Null is "not rated", never a low score — see db/migrations/0151_recipe_rating.sql.
        rating: r.rating,
        // Day only (see api-types.ts's RecipeSummary). The board sorts on it; nothing derives a
        // time of day from it.
        createdAt: r.created_on,
      }));
    },
  };
}
