/**
 * @file plugins/recipes/src/index.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects (same as document-ingestion, shopping-
 * analytics, lists): an `info` object and an async `registerTools`. import_recipe/create_recipe
 * need deps.llm (import's LLM-extraction fallback path, and both's best-effort post-insert
 * ingredient structuring, structureNewRecipeBestEffort). generate_shopping_list_from_meal_plan
 * needs deps.llm (section classification + lazy structuring backfill) and deps.settings (the
 * workspace_timezone its default date range resolves in). Its shopping list is written
 * to core's `list_items`, which announces the insert through @dibbler/orchestrator/list-item-events;
 * a Notion mirror subscribes to that rather than being wired in here. scale_recipe needs deps.llm (lazy structuring backfill)
 * and deps.settings (the deployment default_recipe_servings, orchestratorSettings.ts). The
 * remaining read/write tools (get_recipes, get_recipe, update_recipe, add_meal_plan_entry,
 * remove_meal_plan_entry, move_meal_plan_entry, clear_meal_plan_day) only need ctx.db/ctx.userId,
 * supplied per-call, so they take no constructor deps. get_meal_plan needs deps.settings too, for
 * the same workspace_timezone its default week depends on.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [import_recipe, create_recipe, get_recipes, get_recipe,
 *   update_recipe, delete_recipe, add_meal_plan_entry, remove_meal_plan_entry,
 *   move_meal_plan_entry, clear_meal_plan_day, get_meal_plan,
 *   generate_shopping_list_from_meal_plan, scale_recipe, get_recipe_versions,
 *   get_recipe_version, branch_recipe_version, promote_recipe_version, update_recipe_version, fork_recipe,
 *   list_recipe_batches, add_recipe_batch, delete_recipe_batch]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createImportRecipeTool } from './importRecipeTool.js';
import { createCreateRecipeTool } from './createRecipeTool.js';
import { createGetRecipesTool } from './getRecipesTool.js';
import { createGetRecipeTool } from './getRecipeTool.js';
import { createUpdateRecipeTool } from './updateRecipeTool.js';
import { createDeleteRecipeTool } from './deleteRecipeTool.js';
import { createAddMealPlanEntryTool } from './addMealPlanEntryTool.js';
import { createRemoveMealPlanEntryTool } from './removeMealPlanEntryTool.js';
import { createMoveMealPlanEntryTool } from './moveMealPlanEntryTool.js';
import { createClearMealPlanDayTool } from './clearMealPlanDayTool.js';
import { createGetMealPlanTool } from './getMealPlanTool.js';
import { createGenerateShoppingListFromMealPlanTool } from './shoppingListFromMealPlanTool.js';
import { createScaleRecipeTool } from './scaleRecipeTool.js';
import { createGetRecipeVersionsTool } from './getRecipeVersionsTool.js';
import { createGetRecipeVersionTool } from './getRecipeVersionTool.js';
import { createBranchRecipeVersionTool } from './branchRecipeVersionTool.js';
import { createPromoteRecipeVersionTool } from './promoteRecipeVersionTool.js';
import { createUpdateRecipeVersionTool } from './updateRecipeVersionTool.js';
import { createForkRecipeTool } from './forkRecipeTool.js';
import {
  createAddRecipeBatchTool,
  createDeleteRecipeBatchTool,
  createListRecipeBatchesTool,
} from './recipeBatchesTool.js';

export const info = {
  id: 'recipes',
  name: 'Recipes & Meal Planning',
  description:
    'Create, import, edit, version and copy recipes; plan meals by date; scale servings; and generate a shopping list from the meal plan.',
  // This is the sentence the chat model is shown when it is deciding whether the recipes domain can
  // do what the person just asked. It named only the original half, so "branch this to use fennel"
  // and "copy this as a fish version" looked like capabilities the deployment did not have — the tools
  // existed and were reachable, but nothing advertised them. Kept short on purpose: it is one line in
  // a system-prompt paragraph, not a manual.
  capabilitySummary:
    'Recipe library: import and author, edit (each edit makes a new version), branch a version to try a variation, make a version current, copy a recipe as a new dish, and record batches — the times a version was actually cooked.',
  config: [
    {
      key: 'default_recipe_servings',
      kind: 'number',
      scope: 'household',
      label: 'Default servings',
      help: 'What scale_recipe targets when a recipe is scaled. Unset falls back to the recipe\'s own base servings.',
    },
  ],
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want this at all, or may want the
  // capability without its outside account (docs/modularity.md §1). Default-off.
  checkbox: true,
  surfaces: {
    tools: true,
    // Two views, one add-on. Meal Plans is recipe content, so it belongs with Recipes rather than
    // beside it in the menu — the same relation Books has with its sections. Both are rendered from
    // `plugins/recipes/ui` through frontend/src/lib/pluginViews.ts, and the rail (the recipe list)
    // is this package's too: it writes through `get_recipes`/`update_recipe`/`delete_recipe`, so
    // leaving it in `components/sidebar` would keep a package capability in core chrome.
    views: [{ type: 'recipes' }, { type: 'mealplan' }],
  },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [
    createImportRecipeTool(deps.llm),
    createCreateRecipeTool(deps.llm),
    createGetRecipesTool(),
    createGetRecipeTool(),
    createUpdateRecipeTool(),
    createDeleteRecipeTool(),
    createAddMealPlanEntryTool(),
    createRemoveMealPlanEntryTool(),
    createMoveMealPlanEntryTool(),
    createClearMealPlanDayTool(),
    createGetMealPlanTool(deps.settings),
    createGenerateShoppingListFromMealPlanTool(deps.llm, deps.settings),
    createScaleRecipeTool(deps.llm, deps.settings),
    createGetRecipeVersionsTool(),
    createGetRecipeVersionTool(),
    createBranchRecipeVersionTool(),
    createPromoteRecipeVersionTool(),
    createUpdateRecipeVersionTool(),
    createForkRecipeTool(deps.llm),
    createListRecipeBatchesTool(),
    createAddRecipeBatchTool(),
    createDeleteRecipeBatchTool(),
  ];
}
