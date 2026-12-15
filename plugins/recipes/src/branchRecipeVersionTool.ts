/**
 * @file plugins/recipes/src/branchRecipeVersionTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — mints a version from another version, optionally changing it
 * @description
 * "Try fennel instead of star anise, and if it is better make it main." This is the tool behind that
 * sentence, and it has one job: create a new version whose snapshot came from an existing one.
 *
 * **Branching does not move current.** The point of a branch is to exist alongside what you have,
 * untried. Star anise stays current until someone promotes the fennel version; the branch is visible
 * in the list, carries its own note, and can collect batches. `promote_recipe_version` is the other
 * half.
 *
 * The optional `changes` are applied to the copied snapshot before it is stored, and they are the
 * same fields an edit takes — text ingredient lines, instructions, tags, times, servings. There is no
 * merge and no conflict resolution: a branch is frozen from the moment it is made, so two branches of
 * one version are independent by construction rather than by careful bookkeeping. Bringing a later
 * edit into an existing branch is not offered, deliberately; branch again from the newer version.
 *
 * `parent_version_id` is recorded for lineage display only. Nothing reads it to decide behaviour,
 * which is what keeps "frozen" true.
 *
 * @api-declaration
 *   createBranchRecipeVersionTool() — returns the branch_recipe_version RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isRecipeInstruction } from './recipeSchema.js';
import { createVersion } from './writeRecipeVersion.js';
import type { RecipeSnapshot, StoredInstruction } from './recipeVersion.js';

interface BranchArgs {
  version_id: string;
  name?: string;
  note?: string;
  ingredients?: string[];
  instructions?: StoredInstruction[];
  tags?: string[];
  prepTime?: string;
  cookTime?: string;
  servings?: string;
  /** Create the branch AND make it current in one call — "this is clearly the one". Omitted or
   *  false leaves the current version alone. */
  makeCurrent?: boolean;
}

function isBranchArgs(value: unknown): value is BranchArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.version_id !== 'string' || v.version_id === '') return false;
  if (v.name !== undefined && typeof v.name !== 'string') return false;
  if (v.note !== undefined && typeof v.note !== 'string') return false;
  if (v.ingredients !== undefined && !(Array.isArray(v.ingredients) && v.ingredients.every((i) => typeof i === 'string'))) return false;
  if (v.instructions !== undefined && !(Array.isArray(v.instructions) && v.instructions.every(isRecipeInstruction))) return false;
  if (v.tags !== undefined && !(Array.isArray(v.tags) && v.tags.every((t) => typeof t === 'string'))) return false;
  if (v.prepTime !== undefined && typeof v.prepTime !== 'string') return false;
  if (v.cookTime !== undefined && typeof v.cookTime !== 'string') return false;
  if (v.servings !== undefined && typeof v.servings !== 'string') return false;
  if (v.makeCurrent !== undefined && typeof v.makeCurrent !== 'boolean') return false;
  return true;
}

export function createBranchRecipeVersionTool(): RegisteredTool {
  return {
    definition: {
      name: 'branch_recipe_version',
      description:
        'Create a new version of a recipe from an existing version, optionally with changes, WITHOUT making it the current version. Use this to try a variation alongside what you cook now; promote it later with promote_recipe_version if it turns out better. Versions are frozen: the new one never picks up later edits to the version it came from.',
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'The version to branch from, from get_recipe_versions.' },
          name: {
            type: 'string',
            description: 'An optional short name for the new version, e.g. "Fennel". The number is assigned automatically.',
          },
          note: {
            type: 'string',
            description: 'Why this version exists. This is the history entry, so write the reason: "star anise dominates; fennel grows here".',
          },
          ingredients: {
            type: 'array',
            items: { type: 'string' },
            description: 'Replacement ingredient lines, verbatim. Omit to keep the source version\'s.',
          },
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
            description: 'Replacement instructions. Omit to keep the source version\'s.',
          },
          tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tags. Omit to keep the source version\'s.' },
          prepTime: { type: 'string', description: 'Replacement prep time. Omit to keep the source version\'s.' },
          cookTime: { type: 'string', description: 'Replacement cook time. Omit to keep the source version\'s.' },
          servings: { type: 'string', description: 'Replacement servings. Omit to keep the source version\'s.' },
          makeCurrent: {
            type: 'boolean',
            description: 'Also make the new version the current one. Defaults to false — a branch exists alongside what you cook now until you decide.',
          },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isBranchArgs(args)) {
        throw new Error(
          'branch_recipe_version requires a non-empty version_id, and any fields it does supply must be the same shapes update_recipe takes.',
        );
      }

      const rows = await ctx.db.query<{
        recipe_id: string;
        meal_name: string;
        version_no: number;
        snapshot: RecipeSnapshot;
      }>(
        `select v.recipe_id, rm.meal_name, v.version_no, v.snapshot
           from recipe_versions v
           join recipes_meals rm on rm.recipe_id = v.recipe_id
          where v.version_id = $1 and rm.user_id = $2
          limit 1`,
        [args.version_id, ctx.userId],
      );

      const source = rows[0];
      if (!source) {
        return { branched: false as const, reason: 'that version does not exist' };
      }

      // Copy, then apply only what was supplied. Anything omitted is inherited, which is why a branch
      // with one changed ingredient line records one change and not a rewrite.
      const snapshot: RecipeSnapshot = {
        ingredients: args.ingredients ?? source.snapshot.ingredients,
        instructions: args.instructions ?? source.snapshot.instructions,
        tags: args.tags ?? source.snapshot.tags,
        prepTime: args.prepTime ?? source.snapshot.prepTime,
        cookTime: args.cookTime ?? source.snapshot.cookTime,
        servings: args.servings ?? source.snapshot.servings,
      };

      const created = await createVersion(ctx.db, {
        recipeId: source.recipe_id,
        authorId: ctx.userId,
        snapshot,
        name: args.name ?? null,
        note: args.note ?? null,
        parentVersionId: args.version_id,
        makeCurrent: args.makeCurrent === true,
      });

      return {
        branched: true as const,
        recipeId: source.recipe_id,
        mealName: source.meal_name,
        versionId: created.versionId,
        versionNo: created.versionNo,
        name: args.name ?? null,
        parentVersionId: args.version_id,
        parentVersionNo: source.version_no,
        isCurrent: args.makeCurrent === true,
      };
    },
  };
}
