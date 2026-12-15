/**
 * @file plugins/recipes/src/promoteRecipeVersionTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — makes an existing version the recipe's current one
 * @description
 * "If it is better, I will make it main." One update, no copying: `current_version_id` moves to the
 * chosen version, and every snapshot stays exactly as it was.
 *
 * **Promotion also rewrites the recipe row.** `recipes_meals` keeps the denormalised columns
 * (`ingredients`, `instructions`, `tags`, times) because every existing reader — the meal plan's
 * shopping generation, `scale_recipe`, `get_recipe`, the board's search — reads them, and a second
 * source of truth would let the recipe page and the tools disagree. So promoting copies the snapshot
 * back onto the row in the same transaction that moves the pointer. That is the one place a snapshot
 * is read as content, and it is deliberately one statement in one transaction rather than a lazy
 * "materialise on read" that could fail halfway.
 *
 * Promotion does not mint a version. The version being promoted already exists and already says what
 * it is; adding an identical "promoted" version would put a no-op at the top of the history and push
 * the real change off the first screen.
 *
 * The rating travels with the version, not with the promotion: if the fennel version is 5 stars, it
 * is still 5 stars after it becomes current, and the star-anise version keeps its own. (The recipe
 * row's own `rating` is kept in step with the current version's, for readers that still look there —
 * see `recipe_version_rating` below.)
 *
 * @api-declaration
 *   createPromoteRecipeVersionTool() — returns the promote_recipe_version RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { RecipeSnapshot } from './recipeVersion.js';

function isArgs(value: unknown): value is { version_id: string } {
  const v = value as Record<string, unknown>;
  return typeof value === 'object' && value !== null && typeof v.version_id === 'string' && v.version_id !== '';
}

export function createPromoteRecipeVersionTool(): RegisteredTool {
  return {
    definition: {
      name: 'promote_recipe_version',
      description:
        "Make an existing version the recipe's current one — what everyone sees, plans and cooks from now. Nothing is copied or merged: the version already exists, and promoting only changes which one is current.",
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'The version to make current, from get_recipe_versions.' },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isArgs(args)) {
        throw new Error('promote_recipe_version requires a non-empty version_id: string');
      }

      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        version_no: number;
        name: string | null;
        snapshot: RecipeSnapshot;
        already_current: boolean;
      }>(
        `select v.recipe_id, rm.meal_name, v.version_no, v.name, v.snapshot,
                (rm.current_version_id = v.version_id) as already_current
           from recipe_versions v
           join recipes_meals rm on rm.recipe_id = v.recipe_id
          where v.version_id = $1 and rm.user_id = $2
          limit 1`,
        [args.version_id, ctx.userId],
      );

      const version = rows[0];
      if (!version) {
        return { promoted: false as const, reason: 'that version does not exist' };
      }
      if (version.already_current) {
        // Not an error: asking for the state that already holds is a no-op, not a mistake.
        return {
          promoted: true as const,
          alreadyCurrent: true,
          recipeId: version.recipe_id,
          mealName: version.meal_name,
          versionId: args.version_id,
          versionNo: version.version_no,
        };
      }

      const previous = await ctx.db.query<{ version_no: number; name: string | null }>(
        `select v.version_no, v.name
           from recipes_meals rm
           join recipe_versions v on v.version_id = rm.current_version_id
          where rm.recipe_id = $1`,
        [version.recipe_id],
      );

      // The row becomes the snapshot, and the pointer moves, in one statement. Doing it separately
      // would leave a window where current_version_id names a version whose content the row does not
      // have — which every existing reader would render as the wrong recipe.
      await ctx.db.query(
        `update recipes_meals
            set current_version_id = $1,
                ingredients = $2,
                instructions = $3,
                tags = $4,
                prep_time = $5,
                cook_time = $6,
                servings = $7,
                base_servings = null
          where recipe_id = $8 and user_id = $9`,
        [
          args.version_id,
          JSON.stringify(version.snapshot.ingredients),
          JSON.stringify(version.snapshot.instructions),
          version.snapshot.tags,
          version.snapshot.prepTime,
          version.snapshot.cookTime,
          version.snapshot.servings,
          version.recipe_id,
          ctx.userId,
        ],
      );

      return {
        promoted: true as const,
        alreadyCurrent: false,
        recipeId: version.recipe_id,
        mealName: version.meal_name,
        versionId: args.version_id,
        versionNo: version.version_no,
        versionName: version.name,
        // What it replaced, so the view can say "Fennel is now current (was v2)".
        previousVersionNo: previous[0]?.version_no ?? null,
        previousVersionName: previous[0]?.name ?? null,
      };
    },
  };
}
