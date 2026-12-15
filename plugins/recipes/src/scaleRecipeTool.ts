/**
 * @file plugins/recipes/src/scaleRecipeTool.ts
 * @stamp 2026-11-30
 * @architectural-role IO Wrapper — scales a recipe's ingredients to a target serving count
 * @description
 * The one place scaling math is invoked from (scaleIngredients.ts does the actual arithmetic) —
 * reused by the recipe tab's scale control and by generate_shopping_list_from_meal_plan (each
 * planned meal's own ratio). The recipe is addressed by `recipe_id` or by name, exactly one of the
 * two: the id form is what a Recipes tab uses, since its identity is the record. target_servings is
 * optional: when omitted, resolves the deployment-wide
 * default_recipe_servings setting (orchestratorSettings.ts, "always show recipes scaled for 6"),
 * falling back further to the recipe's own base_servings (ratio 1, unscaled) if no default is set
 * either — same live-read-per-call shape workspace_timezone already uses, so changing the default
 * in Settings takes effect immediately. Structures the recipe first if it's still legacy or missing
 * a base_servings (ensureStructuredIngredients.ts) — a recipe scaled for the first time pays that
 * one-time cost, every scale after is pure arithmetic against the cached structure. When no base
 * serving count can be resolved, the parse still happened and persisted, so the scaled:false
 * response returns those parsed ingredients at ratio 1 rather than making the caller guess whether
 * the recipe is now structured.
 *
 * @api-declaration
 * createScaleRecipeTool(llm, settings) — returns the scale_recipe RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, LLM call on first
 *                      structuring only, reads orchestrator_settings live)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), LLM, orchestrator_settings (via settings)]
 */

import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { ensureStructuredIngredients } from './ensureStructuredIngredients.js';
import { scaleIngredients } from './scaleIngredients.js';

type OrchestratorSettingsStore = PluginDeps['settings'];

interface ScaleRecipeArgs {
  meal_name?: string;
  recipe_id?: string;
  target_servings?: number;
}

/** Exactly one of recipe_id / meal_name. The id form is what the Recipes tab uses once it is keyed
 *  on a record rather than a name. */
function isScaleRecipeArgs(value: unknown): value is ScaleRecipeArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const id = v.recipe_id === undefined ? undefined : typeof v.recipe_id === 'string' && v.recipe_id !== '' ? v.recipe_id : null;
  const name = v.meal_name === undefined ? undefined : typeof v.meal_name === 'string' && v.meal_name !== '' ? v.meal_name : null;
  if (id === null || name === null) return false;
  if (Boolean(id) === Boolean(name)) return false;
  return v.target_servings === undefined || (typeof v.target_servings === 'number' && v.target_servings > 0);
}

export function createScaleRecipeTool(llm: LlmProvider, settings: OrchestratorSettingsStore): RegisteredTool {
  return {
    definition: {
      name: 'scale_recipe',
      description:
        "Scale a recipe's ingredient amounts to a target serving count. Address it by recipe_id (preferred) or by name. Omit target_servings to use the workspace's default scale (Settings tab) or the recipe's own serving count. " +
        'If the recipe is still stored as raw text, this parses and persists the ingredients first; when the recipe has no numeric serving count it still does that parsing, then reports scaled: false with the parsed ingredients (amounts at their unscaled values).',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: 'The recipe id. Preferred when known.' },
          meal_name: { type: 'string', description: 'The recipe name (matched the same way get_recipe matches).' },
          target_servings: {
            type: 'number',
            description: 'The desired serving count. Omit to use the deployment default or the recipe as written.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isScaleRecipeArgs(args)) {
        throw new Error(
          'scale_recipe requires exactly one of recipe_id or meal_name (a non-empty string), and target_servings, if given, must be a positive number',
        );
      }

      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        ingredients: unknown[];
        servings: string | null;
        base_servings: number | null;
        ingredient_structure_version: number | null;
      }>(
        args.recipe_id
          ? `select recipe_id, meal_name, ingredients, servings, base_servings, ingredient_structure_version
             from recipes_meals
             where user_id = $1 and recipe_id = $2
             limit 1`
          : `select recipe_id, meal_name, ingredients, servings, base_servings, ingredient_structure_version
             from recipes_meals
             where user_id = $1 and lower(meal_name) like lower($2)
             order by (lower(meal_name) = lower($3)) desc, meal_name
             limit 1`,
        args.recipe_id ? [ctx.userId, args.recipe_id] : [ctx.userId, `%${args.meal_name}%`, args.meal_name],
      );

      const recipe = rows[0];
      if (!recipe) {
        return { found: false, mealName: args.meal_name ?? '', recipeId: args.recipe_id ?? null };
      }

      const structured = await ensureStructuredIngredients(ctx.db, llm, {
        recipeId: recipe.recipe_id,
        ingredients: recipe.ingredients,
        servings: recipe.servings,
        baseServings: recipe.base_servings,
        ingredientStructureVersion: recipe.ingredient_structure_version,
      });

      if (structured.baseServings === null) {
        return {
          found: true,
          scaled: false,
          reason: 'recipe has no discoverable serving count to scale from',
          recipeId: recipe.recipe_id,
          mealName: recipe.meal_name,
          // Parsing still happened and was persisted before this check, so return the parsed
          // amounts at ratio 1 — the caller can see the recipe is now structured even though
          // there is no serving count to scale against. Same shape as the scaled:true response.
          ingredients: scaleIngredients(structured.ingredients, 1),
        };
      }

      let targetServings = args.target_servings;
      if (targetServings === undefined) {
        const defaultSetting = await settings.get('default_recipe_servings');
        const parsedDefault = defaultSetting === undefined ? NaN : Number(defaultSetting);
        targetServings = Number.isFinite(parsedDefault) ? parsedDefault : structured.baseServings;
      }

      const ratio = targetServings / structured.baseServings;
      const ingredients = scaleIngredients(structured.ingredients, ratio);

      return {
        found: true,
        scaled: true,
        recipeId: recipe.recipe_id,
        mealName: recipe.meal_name,
        baseServings: structured.baseServings,
        targetServings,
        ingredients,
      };
    },
  };
}
