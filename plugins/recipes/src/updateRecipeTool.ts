/**
 * @file plugins/recipes/src/updateRecipeTool.ts
 * @stamp 2026-07-25
 * @architectural-role IO Wrapper — edits a recipe's fields
 * @description
 * Only the fields actually supplied are changed — same "build the SET clause from present keys"
 * approach as updateNoteTool.ts/updateCalendarEventTool.ts — so revising a recipe mid-conversation
 * ("swap the flour for almond flour", "add a step") doesn't require resending the whole thing.
 * Identified by recipe_id (from create_recipe/import_recipe/get_recipe), not meal_name, so an
 * in-progress rename can't collide with get_recipe's fuzzy name match.
 *
 * An `ingredients` edit is always bare lines on the wire (same as create_recipe/import_recipe —
 * a manual edit is honest text, not yet re-interpreted) and, stored as-is, reverts the row to
 * legacy shape: it's re-structured lazily next time it's scaled/shopped
 * (ensureStructuredIngredients.ts), rather than silently re-inferring it inline here, per
 * principles.md §3 (explicit signal outranks inferred). A `servings` edit nulls out
 * `base_servings` too, even if `ingredients` isn't also touched — otherwise a stale numeric base
 * would silently miscompute scaling ratios against a serving count that no longer matches the
 * displayed text.
 *
 * isFavorite is a plain boolean, not a rating: the board's star (plugins/recipes/ui/RecipesLanding.tsx)
 * and the recipe page's (RecipeView.tsx) both call this tool directly (same as get_recipe/scale_recipe
 * do) rather than needing a dedicated tool, since it's just one more field in the same "only supplied
 * fields change" set.
 *
 * `rating` is the considered score beside that quick star: 1-5, or null for "not rated". The two are
 * separate on purpose (db/migrations/0151_recipe_rating.sql) — an install can love a recipe without
 * scoring it, or score a workhorse 4 without starring it. `rating: null` is therefore a real edit
 * that clears a score, while omitting the field leaves it alone; that distinction is why the range
 * check lives in isUpdateRecipeArgs rather than being left to the database's constraint.
 *
 * The response carries ingredientsParsed so a legacy write is visibly pending re-parse rather than
 * looking like a failed or silently different edit.
 *
 * @api-declaration
 * createUpdateRecipeTool() — returns the update_recipe RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isRecipeInstruction } from './recipeSchema.js';
import { isStructuredIngredients, normalizeLegacyIngredient, type RecipeIngredient } from './recipeIngredientSchema.js';
import { createVersion } from './writeRecipeVersion.js';
import { editedFields, needsVersion, snapshotOf } from './recipeVersion.js';

interface UpdateRecipeArgs {
  recipe_id: string;
  mealName?: string;
  ingredients?: string[];
  instructions?: unknown[];
  tags?: string[];
  prepTime?: string;
  cookTime?: string;
  servings?: string;
  isFavorite?: boolean;
  /** 1-5, or null to clear a rating. Absent means "leave it alone", which is why null is distinct
   *  from undefined here. */
  rating?: number | null;
  /** Why this version exists — the history entry. Only meaningful when a content field also changes,
   *  because an opinion change mints no version to attach it to. */
  versionNote?: string;
  /** A short name for the version this edit creates, e.g. "Fennel". Ignored when nothing the version
   *  records actually changed, for the same reason. */
  versionName?: string;
}

function isUpdateRecipeArgs(value: unknown): value is UpdateRecipeArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.recipe_id !== 'string' || v.recipe_id === '') return false;
  if (v.ingredients !== undefined && !(Array.isArray(v.ingredients) && v.ingredients.every((i) => typeof i === 'string'))) return false;
  if (v.instructions !== undefined && !(Array.isArray(v.instructions) && v.instructions.every(isRecipeInstruction))) return false;
  if (v.tags !== undefined && !(Array.isArray(v.tags) && v.tags.every((t) => typeof t === 'string'))) return false;
  if (v.isFavorite !== undefined && typeof v.isFavorite !== 'boolean') return false;
  if (
    v.rating !== undefined &&
    v.rating !== null &&
    !(typeof v.rating === 'number' && Number.isInteger(v.rating) && v.rating >= 1 && v.rating <= 5)
  ) {
    return false;
  }
  if (v.versionNote !== undefined && typeof v.versionNote !== 'string') return false;
  if (v.versionName !== undefined && typeof v.versionName !== 'string') return false;
  return true;
}

interface RecipeRow {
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
}

export function createUpdateRecipeTool(): RegisteredTool {
  return {
    definition: {
      name: 'update_recipe',
      description:
        "Edit a recipe's fields. Only the fields provided are changed. " +
        'A content edit makes a NEW VERSION of the recipe and makes it current — pass versionNote to say why, e.g. "two carrots, and the celery was woody so I halved it"; it is what the person reads in the history later, and without it the version shows no note. ' +
        'ingredients must be plain text lines (string[]) — never the structured amount/unit/item objects returned by get_recipe. ' +
        'An ingredients edit deliberately stores raw text and clears base_servings: ingredientsParsed will be false and amount/unit/scalable will read as null/false until the recipe is next scaled or used for a shopping list, which re-parses it automatically. ' +
        'Omit ingredients to leave an already-parsed recipe untouched. ' +
        'Changing only isFavorite or rating does NOT make a version.',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: 'The recipe to edit (from create_recipe/import_recipe/get_recipe).' },
          mealName: { type: 'string' },
          ingredients: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Bare ingredient lines only, e.g. ["240 ml rum", "1 small cinnamon stick"]. Do not pass amount/unit/item objects; they are rejected. ' +
              'An edit here is stored as unparsed text (base_servings is reset) and is re-parsed lazily on the next scale/shopping-list use. ' +
              'ingredientsParsed: false plus amount/unit null with scalable: false is that legacy state, not a failed edit.',
          },
          instructions: {
            type: 'array',
            items: {
              oneOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: {
                    section: { type: 'string' },
                    steps: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['section', 'steps'],
                  additionalProperties: false,
                },
              ],
            },
          },
          tags: { type: 'array', items: { type: 'string' } },
          prepTime: { type: 'string' },
          cookTime: { type: 'string' },
          servings: { type: 'string' },
          isFavorite: { type: 'boolean', description: 'Mark or unmark this recipe as a favorite.' },
          rating: {
            type: ['integer', 'null'],
            minimum: 1,
            maximum: 5,
            description:
              'How good the recipe turned out, 1-5. Send null to clear a rating. Omit to leave it unchanged. This is separate from isFavorite: the star is a quick "I like this", the rating is the considered score.',
          },
          versionNote: {
            type: 'string',
            description:
              'Why this version exists — the history entry, e.g. "two carrots, and the celery was woody so I halved it". Supply it whenever you make a content edit: it is the only place the reason is recorded, and a version without one shows no note to the person reading the history. Ignored when no content field changes.',
          },
          versionName: {
            type: 'string',
            description:
              'A short name for the new version, e.g. "Fennel". Optional; versions are numbered automatically and most do not need a name.',
          },
        },
        required: ['recipe_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdateRecipeArgs(args)) {
        throw new Error(
          'update_recipe requires a recipe_id: string and well-formed optional fields. ' +
            'ingredients must be plain text lines (string[]) — structured amount/unit/item objects are not accepted. ' +
            'Send the recipe back as its raw lines instead; the edit is re-parsed on the next scale/shopping-list use.',
        );
      }
      const sets: string[] = [];
      const params: unknown[] = [args.recipe_id, ctx.userId];
      const push = (column: string, value: unknown) => {
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      };
      if (args.mealName !== undefined) push('meal_name', args.mealName);
      if (args.ingredients !== undefined) push('ingredients', JSON.stringify(args.ingredients));
      if (args.instructions !== undefined) push('instructions', JSON.stringify(args.instructions));
      if (args.tags !== undefined) push('tags', args.tags);
      if (args.prepTime !== undefined) push('prep_time', args.prepTime);
      if (args.cookTime !== undefined) push('cook_time', args.cookTime);
      if (args.servings !== undefined) push('servings', args.servings);
      if (args.isFavorite !== undefined) push('is_favorite', args.isFavorite);
      // `rating: null` is a real edit (clear it), so the test is `!== undefined`, not truthiness.
      if (args.rating !== undefined) push('rating', args.rating);
      // The version note and name are not columns: they are carried into the version this edit
      // mints. `push` would try to write them to the recipe row, so they are deliberately excluded
      // here rather than filtered later.
      // A bare-lines ingredients edit reverts the row to legacy shape on its own (it's just a
      // string[] write). base_servings needs an explicit null-out on either edit, though — an
      // ingredients edit means the old structure/base no longer describes what's stored, and a
      // servings edit means the old numeric base no longer matches the displayed text.
      if (args.ingredients !== undefined || args.servings !== undefined) push('base_servings', null);

      if (sets.length === 0) {
        throw new Error('update_recipe requires at least one field to change');
      }
      // Named here rather than used silently: the version note/name are the only args that do not
      // become a column, and a caller who sends only those should learn why nothing happened.
      const contentFields = editedFields(args as unknown as Record<string, unknown>);
      if (contentFields.length === 0 && (args.versionNote !== undefined || args.versionName !== undefined)) {
        throw new Error(
          'update_recipe: versionNote/versionName describe a new version, so they need a content change to attach to — edit a field as well, or use branch_recipe_version to record a variation without touching the recipe.',
        );
      }

      // Which version this edit is replacing, read before the write moves the pointer. This is the
      // parent a diff compares against; without it a version has nothing to be compared with, so the
      // versions list had no "changes" disclosure — and "Make current" lived inside the panel that
      // disclosure opens.
      const [before] = await ctx.db.query<{ current_version_id: string | null }>(
        'select current_version_id from recipes_meals where recipe_id = $1 and user_id = $2',
        [args.recipe_id, ctx.userId],
      );

      const [row] = await ctx.db.query<RecipeRow>(
        `update recipes_meals set ${sets.join(', ')} where recipe_id = $1 and user_id = $2
         returning recipe_id, meal_name, ingredients, instructions, tags, prep_time, cook_time, servings, base_servings, is_favorite, rating`,
        params,
      );
      if (!row) return { found: false, recipeId: args.recipe_id };

      // A content change mints a version; an opinion change (favourite, rating) does not. The row has
      // just been written, so the snapshot is built from it — what the database actually holds rather
      // than what the arguments said, which is the difference that keeps history honest about
      // omitted fields.
      let version: { versionId: string; versionNo: number } | null = null;
      if (needsVersion(args as unknown as Record<string, unknown>)) {
        version = await createVersion(ctx.db, {
          recipeId: row.recipe_id,
          authorId: ctx.userId,
          snapshot: snapshotOf(row),
          name: args.versionName ?? null,
          note: args.versionNote ?? null,
          parentVersionId: before?.current_version_id ?? null,
          makeCurrent: true,
        });
      }
      const ingredientsParsed = isStructuredIngredients(row.ingredients);
      const ingredients: RecipeIngredient[] = ingredientsParsed
        ? (row.ingredients as RecipeIngredient[])
        : (row.ingredients as string[]).map(normalizeLegacyIngredient);
      return {
        found: true,
        recipeId: row.recipe_id,
        mealName: row.meal_name,
        ingredients,
        ingredientsParsed,
        instructions: row.instructions,
        tags: row.tags,
        baseServings: row.base_servings,
        prepTime: row.prep_time,
        cookTime: row.cook_time,
        servings: row.servings,
        isFavorite: row.is_favorite,
        rating: row.rating,
        versionId: version?.versionId ?? null,
        versionNo: version?.versionNo ?? null,
      };
    },
  };
}
