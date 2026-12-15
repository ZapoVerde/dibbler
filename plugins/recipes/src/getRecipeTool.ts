/**
 * @file plugins/recipes/src/getRecipeTool.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — reads one full recipe, by id or by name
 * @description
 * The detail view: full ingredients + instructions for one recipe, addressed either by `recipe_id`
 * or by case-insensitive name (matching lists' findOrCreateList lookup convention — chat callers
 * give a name, not a uuid). Exactly one of the two is required. The id form is what a Recipes tab
 * uses: a tab is keyed on the record it shows, and a name is not an identity once a recipe can be
 * renamed. Ambiguous/no match is a normal, expected outcome (not an error) so the model can tell the
 * user "couldn't find that" or ask which one they meant, rather than the tool call failing. A
 * deleted id answers the same way a missing name does, which is what lets an open tab say "this
 * recipe no longer exists" instead of erroring.
 *
 * Never triggers ingredient structuring — reading a recipe stays free/instant regardless of
 * whether it's been scaled/shopped-from yet. A legacy (pre-feature or reverted-by-edit) row is
 * normalized on the fly for the response only (normalizeLegacyIngredient,
 * recipeIngredientSchema.ts) so the response shape is always RecipeIngredient[], without
 * persisting anything or calling the LLM — that only happens via scale_recipe/
 * generate_shopping_list_from_meal_plan (ensureStructuredIngredients.ts). ingredientsParsed in the
 * response distinguishes that pending legacy shape from a genuinely parsed row.
 *
 * @api-declaration
 * createGetRecipeTool() — returns the get_recipe RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isStructuredIngredients, normalizeLegacyIngredient, type RecipeIngredient } from './recipeIngredientSchema.js';

function isGetRecipeArgs(value: unknown): value is { meal_name?: string; recipe_id?: string } {
  const v = value as Record<string, unknown>;
  if (typeof value !== 'object' || value === null) return false;
  const id = v.recipe_id === undefined ? undefined : typeof v.recipe_id === 'string' && v.recipe_id !== '' ? v.recipe_id : null;
  const name = v.meal_name === undefined ? undefined : typeof v.meal_name === 'string' && v.meal_name !== '' ? v.meal_name : null;
  if (id === null || name === null) return false; // present but wrong type/empty
  return Boolean(id) !== Boolean(name); // exactly one of the two
}

export function createGetRecipeTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_recipe',
      description:
        'Get the full ingredients and instructions for one recipe, by recipe_id when you have it or by name. ' +
        'ingredientsParsed says whether the stored ingredients are already parsed; when it is false they come back as amount/unit null and scalable: false, which is their pending state, not a broken recipe. ' +
        'get_recipe never triggers parsing — scale_recipe or generate_shopping_list_from_meal_plan does that.',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: 'The recipe id, from get_recipes or a meal plan entry. Preferred when known.' },
          meal_name: { type: 'string', description: 'The recipe name (or a close match to search for).' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isGetRecipeArgs(args)) {
        throw new Error('get_recipe requires exactly one of recipe_id or meal_name: a non-empty string');
      }

      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        ingredients: unknown[];
        instructions: unknown[];
        tags: string[];
        prep_time: string | null;
        cook_time: string | null;
        servings: string | null;
        base_servings: number | null;
        is_favorite: boolean;
        rating: number | null;
        source_url: string | null;
        current_version_id: string | null;
        current_version_no: number | null;
        forked_from_recipe_id: string | null;
        forked_from_name: string | null;
      }>(
        args.recipe_id
          ? `select rm.recipe_id, rm.meal_name, rm.ingredients, rm.instructions, rm.tags, rm.prep_time, rm.cook_time,
                    rm.servings, rm.base_servings, rm.is_favorite, rm.rating, rm.source_url,
                    rm.current_version_id, cv.version_no as current_version_no, rm.forked_from_recipe_id, rm.forked_from_name
             from recipes_meals rm
             left join recipe_versions cv on cv.version_id = rm.current_version_id
             where rm.user_id = $1 and rm.recipe_id = $2
             limit 1`
          : `select rm.recipe_id, rm.meal_name, rm.ingredients, rm.instructions, rm.tags, rm.prep_time, rm.cook_time,
                    rm.servings, rm.base_servings, rm.is_favorite, rm.rating, rm.source_url,
                    rm.current_version_id, cv.version_no as current_version_no, rm.forked_from_recipe_id, rm.forked_from_name
             from recipes_meals rm
             left join recipe_versions cv on cv.version_id = rm.current_version_id
             where rm.user_id = $1 and lower(rm.meal_name) like lower($2)
             order by (lower(rm.meal_name) = lower($3)) desc, rm.meal_name
             limit 1`,
        args.recipe_id ? [ctx.userId, args.recipe_id] : [ctx.userId, `%${args.meal_name}%`, args.meal_name],
      );

      const recipe = rows[0];
      if (!recipe) {
        // An id that no longer exists is reported the same way a name that matches nothing is: a
        // normal "not found", not an error. An open tab on a deleted recipe depends on that.
        return { found: false, mealName: args.meal_name ?? '', recipeId: args.recipe_id ?? null };
      }

      const ingredientsParsed = isStructuredIngredients(recipe.ingredients);
      const ingredients: RecipeIngredient[] = ingredientsParsed
        ? (recipe.ingredients as RecipeIngredient[])
        : (recipe.ingredients as string[]).map(normalizeLegacyIngredient);

      return {
        found: true,
        recipeId: recipe.recipe_id,
        mealName: recipe.meal_name,
        ingredients,
        ingredientsParsed,
        instructions: recipe.instructions,
        tags: recipe.tags,
        prepTime: recipe.prep_time,
        cookTime: recipe.cook_time,
        servings: recipe.servings,
        baseServings: recipe.base_servings,
        isFavorite: recipe.is_favorite,
        // 1-5, or null when unrated. Null is "unknown", not "bad".
        rating: recipe.rating,
        // The recipe owns the pointer to the web page it came from. The meal plan links to the
        // recipe; the recipe links out. Null for anything created in conversation (create_recipe).
        sourceUrl: recipe.source_url,
        // Which version this recipe currently is, and where it was copied from. The version list is
        // a separate read (get_recipe_versions) because it is only needed by the Versions panel.
        currentVersionId: recipe.current_version_id,
        currentVersionNo: recipe.current_version_no,
        forkedFromRecipeId: recipe.forked_from_recipe_id,
        forkedFromName: recipe.forked_from_name,
      };
    },
  };
}
