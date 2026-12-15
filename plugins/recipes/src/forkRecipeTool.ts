/**
 * @file plugins/recipes/src/forkRecipeTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — copy a recipe into a new one, with lineage and version 1
 * @description
 * "I have a few taco recipes; adding another is forking the TVP ones and changing the ingredients."
 * That is this tool, and it is deliberately different from `branch_recipe_version`:
 *
 *   - **Fork** makes a NEW RECIPE. It appears on the board, it can be planned for dinner, it has its
 *     own versions from day one. It records where it came from for display, and then it is a peer.
 *   - **Branch** makes a new VERSION of the same recipe: the same dish, a different take, competing
 *     for "current".
 *
 * The distinction is what keeps the library honest. Fish-stick tacos are not a version of TVP tacos —
 * they are a different dinner — and modelling them as a branch would leave one "Tacos" whose second
 * version is a different food. Equally, fennel bitters IS a version of star-anise bitters: making it
 * a fork would put two bitters on the board with no answer to "which one is the recipe".
 *
 * The new recipe gets version 1 holding the copied content (with any supplied changes applied), so it
 * starts life on exactly the same footing as any recipe created from scratch. `forked_from_recipe_id`
 * and `forked_from_name` record the lineage; the name is stored rather than joined because it must
 * survive the parent being deleted, which is the only part of the parent a fork still needs.
 *
 * Batches and versions of the parent are NOT copied. A fork is a new dish; "I have made this twice"
 * was true of the other one.
 *
 * @api-declaration
 *   createForkRecipeTool(llm) — returns the fork_recipe RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, best-effort LLM structuring)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given), LLM]
 */

import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { structureNewRecipeBestEffort } from './ensureStructuredIngredients.js';
import { isRecipeInstruction } from './recipeSchema.js';
import { createVersion } from './writeRecipeVersion.js';
import type { RecipeSnapshot, StoredInstruction } from './recipeVersion.js';

interface ForkArgs {
  recipe_id: string;
  mealName?: string;
  ingredients?: string[];
  instructions?: StoredInstruction[];
  tags?: string[];
  prepTime?: string;
  cookTime?: string;
  servings?: string;
}

function isForkArgs(value: unknown): value is ForkArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.recipe_id !== 'string' || v.recipe_id === '') return false;
  if (v.mealName !== undefined && (typeof v.mealName !== 'string' || v.mealName === '')) return false;
  if (v.ingredients !== undefined && !(Array.isArray(v.ingredients) && v.ingredients.every((i) => typeof i === 'string'))) return false;
  if (v.instructions !== undefined && !(Array.isArray(v.instructions) && v.instructions.every(isRecipeInstruction))) return false;
  if (v.tags !== undefined && !(Array.isArray(v.tags) && v.tags.every((t) => typeof t === 'string'))) return false;
  if (v.prepTime !== undefined && typeof v.prepTime !== 'string') return false;
  if (v.cookTime !== undefined && typeof v.cookTime !== 'string') return false;
  if (v.servings !== undefined && typeof v.servings !== 'string') return false;
  return true;
}

/** The default name for a fork. "(copy)" rather than "(fork)" or "(mine)" because it says what the
 *  row is without teaching git vocabulary to someone who did not ask for it. */
function defaultForkName(name: string): string {
  return `${name} (copy)`;
}

export function createForkRecipeTool(llm: LlmProvider): RegisteredTool {
  return {
    definition: {
      name: 'fork_recipe',
      description:
        'Copy a recipe into a new recipe (the board gets a new dish), optionally changing it as it is copied. Use this when the result is a different dish — fish-stick tacos from TVP tacos. If it is the same dish with a change you want to compare, use branch_recipe_version instead: that keeps one recipe with two versions instead of two recipes.',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: 'The recipe to copy.' },
          mealName: { type: 'string', description: 'Name for the new recipe. Defaults to the original\'s name with " (copy)" appended.' },
          ingredients: { type: 'array', items: { type: 'string' }, description: 'Replacement ingredient lines. Omit to copy the original\'s.' },
          instructions: {
            type: 'array',
            items: {
              oneOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: { section: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } },
                  required: ['section', 'steps'],
                  additionalProperties: false,
                },
              ],
            },
            description: 'Replacement instructions. Omit to copy the original\'s.',
          },
          tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tags. Omit to copy the original\'s.' },
          prepTime: { type: 'string', description: 'Replacement prep time. Omit to copy the original\'s.' },
          cookTime: { type: 'string', description: 'Replacement cook time. Omit to copy the original\'s.' },
          servings: { type: 'string', description: 'Replacement servings. Omit to copy the original\'s.' },
        },
        required: ['recipe_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isForkArgs(args)) {
        throw new Error(
          'fork_recipe requires a non-empty recipe_id, and any fields it does supply must be the same shapes create_recipe takes.',
        );
      }

      // Read the ORIGINAL's current snapshot rather than its row: the row is the denormalised copy of
      // whatever is current, and going through the snapshot keeps fork consistent with branch.
      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        snapshot: RecipeSnapshot;
      }>(
        `select rm.recipe_id, rm.meal_name, v.snapshot
           from recipes_meals rm
           join recipe_versions v on v.version_id = rm.current_version_id
          where rm.recipe_id = $1 and rm.user_id = $2
          limit 1`,
        [args.recipe_id, ctx.userId],
      );

      const source = rows[0];
      if (!source) {
        return { forked: false as const, reason: 'that recipe does not exist, or has no current version' };
      }

      const snapshot: RecipeSnapshot = {
        ingredients: args.ingredients ?? source.snapshot.ingredients,
        instructions: args.instructions ?? source.snapshot.instructions,
        tags: args.tags ?? source.snapshot.tags,
        prepTime: args.prepTime ?? source.snapshot.prepTime,
        cookTime: args.cookTime ?? source.snapshot.cookTime,
        servings: args.servings ?? source.snapshot.servings,
      };
      const mealName = args.mealName ?? defaultForkName(source.meal_name);

      const inserted = await ctx.db.query<{ recipe_id: string }>(
        `insert into recipes_meals (user_id, meal_name, ingredients, instructions, tags, prep_time, cook_time, servings, source_url,
                                    forked_from_recipe_id, forked_from_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, null, $9, $10)
         returning recipe_id`,
        [
          ctx.userId,
          mealName,
          JSON.stringify(snapshot.ingredients),
          JSON.stringify(snapshot.instructions),
          snapshot.tags,
          snapshot.prepTime,
          snapshot.cookTime,
          snapshot.servings,
          source.recipe_id,
          source.meal_name,
        ],
      );
      const recipeId = inserted[0]!.recipe_id;

      // Version 1 is the fork's own history starting point. Its note records where it came from, so
      // the version list on a fork is never empty and its first entry reads sensibly.
      const version = await createVersion(ctx.db, {
        recipeId,
        authorId: ctx.userId,
        snapshot,
        name: null,
        note: `Copied from ${source.meal_name}.`,
        parentVersionId: null,
        makeCurrent: true,
      });

      await structureNewRecipeBestEffort(ctx.db, llm, recipeId, snapshot.ingredients, snapshot.servings);

      return {
        forked: true as const,
        recipeId,
        mealName,
        versionId: version.versionId,
        versionNo: version.versionNo,
        forkedFromRecipeId: source.recipe_id,
        forkedFromName: source.meal_name,
      };
    },
  };
}
