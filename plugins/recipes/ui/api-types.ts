/**
 * @file plugins/recipes/ui/api-types.ts
 * @stamp 2026-11-11
 * @architectural-role Pure Function — hand-written response shapes for the recipe and meal-plan tools
 * @description
 * The wire shapes for recipes (plugins/recipes): an ingredient as stored, the same ingredient
 * after scaling, recipe summaries and detail, and the update/scale/delete/import results.
 * Meal-plan entries and the shopping-list export live here too because they are the same
 * plugin's tool surface. `servings` is deliberately a free-text string while `baseServings`
 * is the numeric one — see the comment on RecipeSummary.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * RecipeIngredient, ScaledIngredient — a stored ingredient and its scaled form with a display
 *   amount
 * RecipeSummary, RecipeDetailResult — list row and found/not-found detail union
 * RecipeVersionSummary, RecipeVersionsResult — the version list and each version's counts
 * RecipeVersionResult — one version's snapshot plus the version it was forked from
 * BranchRecipeVersionResult, PromoteRecipeVersionResult, UpdateRecipeVersionResult, ForkRecipeResult
 *   — version mutation outcomes
 * RecipeBatch — one making of one version
 * UpdateRecipeResult, ScaleRecipeResult, DeleteRecipeResult, ImportRecipeResult — one
 *   mutation's outcome
 * MealPlanEntry, AddMealPlanEntryResult, RemoveMealPlanEntryResult, MoveMealPlanEntryResult,
 *   ClearMealPlanDayResult — the meal plan's row and its mutation shapes
 *
 * `GenerateShoppingListResult` is deliberately NOT here. Shopping is core, its view renders that
 * outcome, and a core module may not import from a package's `ui/` — so the shape lives in
 * `frontend/src/api/types/lists.ts` beside the list shapes it describes. The same rule is why the
 * shell's title-bar meta lives in `frontend/src/lib/` rather than beside the component that renders
 * it: a shape two owners need belongs where both may reach it.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// plugins/recipes/src/recipeIngredientSchema.ts
export interface RecipeIngredient {
  raw: string;
  amount: number | null;
  unit: string | null;
  item: string;
  modifier: string | null;
  scalable: boolean;
}

// plugins/recipes/src/recipeIngredientSchema.ts / scaleIngredients.ts
export interface ScaledIngredient extends RecipeIngredient {
  amountDisplay: string | null;
}

// plugins/recipes/src/getRecipesTool.ts
export interface RecipeSummary {
  recipeId: string;
  mealName: string;
  tags: string[];
  prepTime: string | null;
  cookTime: string | null;
  // Free-text yield, e.g. "4-6" — NOT a number. (Previously mistyped as number | null here; the
  // real DB/tool value has always been the human-readable string.) baseServings is the numeric one.
  servings: string | null;
  baseServings: number | null;
  isFavorite: boolean;
  /** How good the recipe turned out, 1-5, or null when it has not been rated. Distinct from
   *  `isFavorite`: the star is a quick "I like this", the rating is the considered score. Null is
   *  "unknown", not "bad" — a 4-plus filter must exclude it rather than rank it last. */
  rating: number | null;
  /** The day the recipe was added, as Y-M-D. `to_char`ed server-side like the meal plan's
   *  `plannedDate`, because the board's "Newest" sort only needs a day and a raw timestamptz would
   *  arrive as a full instant the view has to interpret. */
  createdAt: string;
}

// plugins/recipes/src/getRecipeTool.ts
export type RecipeDetailResult =
  | { found: false; mealName: string; recipeId?: string | null }
  | {
      found: true;
      recipeId: string;
      mealName: string;
      ingredients: RecipeIngredient[];
      instructions: (string | { section: string; steps: string[] })[];
      tags: string[];
      prepTime: string | null;
      cookTime: string | null;
      servings: string | null;
      baseServings: number | null;
      isFavorite: boolean;
      /** 1-5, or null when unrated (see RecipeSummary.rating). */
      rating: number | null;
      /** The page this recipe was imported from, or null for one authored in conversation. The
       *  recipe owns this pointer: the meal plan links to the recipe, not out to the web. */
      sourceUrl: string | null;
      /** The version the recipe currently is. Null only for a row the version backfill could not
       *  reach (never in practice). */
      currentVersionId: string | null;
      currentVersionNo: number | null;
      /** The recipe this was copied from, and its name at the time. Both null for an original. The
       *  name is stored so lineage survives the parent being deleted. */
      forkedFromRecipeId: string | null;
      forkedFromName: string | null;
    };

// plugins/recipes/src/updateRecipeTool.ts
export type UpdateRecipeResult =
  | { found: false; recipeId: string }
  | {
      found: true;
      recipeId: string;
      mealName: string;
      ingredients: RecipeIngredient[];
      instructions: (string | { section: string; steps: string[] })[];
      tags: string[];
      baseServings: number | null;
      prepTime: string | null;
      cookTime: string | null;
      servings: string | null;
      isFavorite: boolean;
      rating: number | null;
      /** The version this edit minted, or null when nothing a version records changed (a favourite
       *  or rating write). */
      versionId: string | null;
      versionNo: number | null;
    };

// plugins/recipes/src/scaleRecipeTool.ts
export type ScaleRecipeResult =
  | { found: false; mealName: string; recipeId?: string | null }
  | { found: true; scaled: false; reason: string; recipeId: string; mealName: string }
  | {
      found: true;
      scaled: true;
      recipeId: string;
      mealName: string;
      baseServings: number;
      targetServings: number;
      ingredients: ScaledIngredient[];
    };

// plugins/recipes/src/deleteRecipeTool.ts
export interface DeleteRecipeResult {
  deleted: boolean;
  mealName?: string;
}

// plugins/recipes/src/importRecipeTool.ts
export interface ImportRecipeResult {
  recipeId: string;
  mealName: string;
  ingredientCount: number;
  tags: string[];
}

// plugins/recipes/src/getMealPlanTool.ts
export interface MealPlanEntry {
  planEntryId: string;
  plannedDate: string;
  mealLabel: string | null;
  mealName: string;
  /** The recipe this meal was planned from. A planned meal has no other pointer: it links to
   *  Dibbler's own recipe, and the recipe links out to the web page it came from. */
  recipeId: string;
  targetServings: number | null;
  /** The recipe's own score and star, carried so the plan can show "we didn't like this last time"
   *  where the decision is actually made. Read-only here: rating a meal is a recipe edit. */
  rating: number | null;
  isFavorite: boolean;
}

// plugins/recipes/src/addMealPlanEntryTool.ts
export type AddMealPlanEntryResult =
  | { planned: false; reason: string }
  | {
      planned: true;
      mealName: string;
      plannedDate: string;
      mealLabel: string | null;
      targetServings: number | null;
      /** True when this call replaced the meal already in that slot. */
      replaced: boolean;
      /** The meal that was replaced, when a different recipe took its slot. */
      replacedMealName?: string;
      /** Shopping rows the replaced meal needed that were removed; the replaced slot keeps none. */
      removedShoppingItems?: string[];
      /** Shopping rows another meal still needs, which stayed on the list. */
      keptShoppingItems?: string[];
    };

// plugins/recipes/src/removeMealPlanEntryTool.ts
export interface RemoveMealPlanEntryResult {
  deleted: boolean;
  planEntryId: string;
  plannedDate?: string;
  mealLabel?: string | null;
  /** The recipe that was planned, and whether its shopping rows had been generated. */
  mealName?: string;
  wasGenerated?: boolean;
  /** Shopping rows that existed only for this meal and were removed with it. */
  removedShoppingItems?: string[];
  /** Shopping rows another meal still needs; they stay on the list and no longer name this one. */
  keptShoppingItems?: string[];
}

// plugins/recipes/src/moveMealPlanEntryTool.ts
export type MoveMealPlanEntryResult =
  | { moved: false; reason: string }
  | {
      moved: true;
      planEntryId: string;
      plannedDate: string;
      mealLabel: string | null;
      mealName: string;
      /** Absent on a move that changed nothing (the entry was already in the target slot). */
      from?: { plannedDate: string; mealLabel: string | null };
      /** True when the target slot held a meal, which was replaced by this move. */
      replaced: boolean;
      replacedMeal?: {
        mealName: string;
        removedShoppingItems: string[];
        keptShoppingItems: string[];
      } | null;
    };

// plugins/recipes/src/clearMealPlanDayTool.ts
export interface ClearMealPlanDayResult {
  cleared: number;
  plannedDate: string;
  meals: { planEntryId: string; mealLabel: string | null; mealName: string; wasGenerated: boolean }[];
  removedShoppingItems: string[];
  keptShoppingItems: string[];
}

// plugins/recipes/src/getRecipeVersionsTool.ts
export interface RecipeVersionSummary {
  versionId: string;
  versionNo: number;
  name: string | null;
  /** Why this version exists. The commit message, now that there are no commits. */
  note: string | null;
  authorName: string;
  createdAt: string;
  isCurrent: boolean;
  parentVersionId: string | null;
  parentVersionNo: number | null;
  /** Times this version was actually made (recipe_batches), distinct from the recipe's plan count. */
  batchCount: number;
  lastMadeOn: string | null;
}

export interface RecipeVersionsResult {
  recipeId: string;
  /** Times the recipe was planned. The plan points at the recipe, so it cannot say which version. */
  plannedCount: number;
  versions: RecipeVersionSummary[];
}

// plugins/recipes/ui/recipeVersionDiff.ts reads this shape; see src/recipeVersion.ts for the snapshot
export interface RecipeVersionSnapshot {
  ingredients: string[];
  instructions: (string | { section: string; steps: string[] })[];
  tags: string[];
  prepTime: string | null;
  cookTime: string | null;
  servings: string | null;
}

// plugins/recipes/src/getRecipeVersionTool.ts
export type RecipeVersionResult =
  | { found: false; versionId: string }
  | {
      found: true;
      versionId: string;
      versionNo: number;
      name: string | null;
      note: string | null;
      createdAt: string;
      authorName: string;
      isCurrent: boolean;
      batchCount: number;
      recipeId: string;
      mealName: string;
      snapshot: RecipeVersionSnapshot;
      /** The version the recipe actually is, so the banner can name it instead of saying
       *  "the current version is unchanged". */
      currentVersionNo: number | null;
      currentVersionName: string | null;
      /** The version this was forked from, fully, so a diff needs no second call. */
      parent: {
        versionId: string;
        versionNo: number;
        name: string | null;
        note: string | null;
        createdAt: string;
        snapshot: RecipeVersionSnapshot;
      } | null;
    };

// plugins/recipes/src/branchRecipeVersionTool.ts
export type BranchRecipeVersionResult =
  | { branched: false; reason: string }
  | {
      branched: true;
      recipeId: string;
      mealName: string;
      versionId: string;
      versionNo: number;
      name: string | null;
      parentVersionId: string;
      parentVersionNo: number;
      isCurrent: boolean;
    };

// plugins/recipes/src/promoteRecipeVersionTool.ts
export type PromoteRecipeVersionResult =
  | { promoted: false; reason: string }
  | {
      promoted: true;
      /** True when it was already current and nothing changed. */
      alreadyCurrent: boolean;
      recipeId: string;
      mealName: string;
      versionId: string;
      versionNo: number;
      versionName?: string | null;
      previousVersionNo?: number | null;
      previousVersionName?: string | null;
    };

// plugins/recipes/src/forkRecipeTool.ts
export type ForkRecipeResult =
  | { forked: false; reason: string }
  | {
      forked: true;
      recipeId: string;
      mealName: string;
      versionId: string;
      versionNo: number;
      forkedFromRecipeId: string;
      forkedFromName: string;
    };

// plugins/recipes/src/updateRecipeVersionTool.ts
export type UpdateRecipeVersionResult =
  | { updated: false; versionId: string }
  | { updated: true; versionId: string; versionNo: number; name: string | null; note: string | null };

// plugins/recipes/src/recipeBatchesTool.ts
export interface RecipeBatch {
  batchId: string;
  /** The day it was made, Y-M-D. */
  madeOn: string;
  note: string | null;
  authorName: string;
  /** The day the batch was recorded, which can be later than the day it was made. */
  loggedOn: string;
}
