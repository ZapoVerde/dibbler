/**
 * @file plugins/recipes/src/getRecipeVersionsTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — the version list for one recipe, with each version's batch count
 * @description
 * What the recipe page's Versions list reads. Summaries only: the number, the name and note, the
 * author, when it was made, its rating, how many times it has been made, and whether it is current.
 * Snapshots are deliberately NOT returned here — a recipe with twenty versions must not ship twenty
 * full recipes to render a list, and the diff only needs two at a time (`get_recipe_version`).
 *
 * Two counts rather than one, because they answer different questions and their difference is the
 * interesting fact:
 *
 *   - `batchCount` — times this version was actually made (recipe_batches).
 *   - `plannedCount` — times the recipe was planned in the meal plan. This is the recipe's, not the
 *     version's: the plan points at the recipe, so a plan entry cannot say which version it meant.
 *     Shown beside the made-count it reads "planned 6, made 3", which is a fact about the deployment
 *     rather than about the recipe.
 *
 * Current is resolved from `recipes_meals.current_version_id` rather than "the highest number",
 * because promoting an older version makes current *not* the newest — which is the whole point of
 * promotion.
 *
 * @api-declaration
 *   createGetRecipeVersionsTool() — returns the get_recipe_versions RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

function isArgs(value: unknown): value is { recipe_id: string } {
  const v = value as Record<string, unknown>;
  return typeof value === 'object' && value !== null && typeof v.recipe_id === 'string' && v.recipe_id !== '';
}

export function createGetRecipeVersionsTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_recipe_versions',
      description:
        "List a recipe's versions, newest first, with each one's note, author, rating, how many times it has been made, and which one is current. Snapshots are not included — use get_recipe_version for one version's full content.",
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: 'The recipe whose versions to list.' },
        },
        required: ['recipe_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isArgs(args)) {
        throw new Error('get_recipe_versions requires a non-empty recipe_id: string');
      }
      const rows = await ctx.db.query<{
        version_id: string;
        version_no: number;
        name: string | null;
        note: string | null;
        author_name: string;
        created_on: string;
        is_current: boolean;
        parent_version_id: string | null;
        parent_version_no: number | null;
        batch_count: number;
        last_made_on: string | null;
      }>(
        `select v.version_id, v.version_no, v.name, v.note,
                author.name as author_name,
                to_char(v.created_at, 'YYYY-MM-DD') as created_on,
                (rm.current_version_id = v.version_id) as is_current,
                v.parent_version_id,
                parent.version_no as parent_version_no,
                (select count(*)::int from recipe_batches b where b.version_id = v.version_id) as batch_count,
                (select to_char(max(b.made_on), 'YYYY-MM-DD') from recipe_batches b where b.version_id = v.version_id) as last_made_on
           from recipe_versions v
           join recipes_meals rm on rm.recipe_id = v.recipe_id
           join users author on author.user_id = v.author_id
           left join recipe_versions parent on parent.version_id = v.parent_version_id
          where v.recipe_id = $1 and rm.user_id = $2
          order by v.version_no desc`,
        [args.recipe_id, ctx.userId],
      );

      // The recipe's own plan count, so the view can show "planned 6 · made 3" without a second call.
      const planned = await ctx.db.query<{ count: number }>(
        `select count(*)::int as count from meal_plan_entries where recipe_id = $1 and user_id = $2`,
        [args.recipe_id, ctx.userId],
      );

      return {
        recipeId: args.recipe_id,
        plannedCount: planned[0]?.count ?? 0,
        versions: rows.map((r) => ({
          versionId: r.version_id,
          versionNo: r.version_no,
          name: r.name,
          note: r.note,
          authorName: r.author_name,
          createdAt: r.created_on,
          isCurrent: r.is_current,
          parentVersionId: r.parent_version_id,
          parentVersionNo: r.parent_version_no,
          batchCount: r.batch_count,
          lastMadeOn: r.last_made_on,
        })),
      };
    },
  };
}
