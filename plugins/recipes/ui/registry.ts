/**
 * @file plugins/recipes/ui/registry.ts
 * @stamp 2026-11-30
 * @architectural-role Pure Presentation — this package's view declarations
 * @description
 * The package-local half of the plugin-UI seam: the shell globs every `ui/registry.ts` at build time
 * (`frontend/src/lib/pluginViews.ts`), so the Recipes and Meal Plan tabs need no core edit.
 *
 * There is no rail. Recipes used to be a master–detail pair — a sidebar browser plus a detail pane —
 * which meant the package had two halves mounted by two owners and had to keep them in step through
 * its own store. The board and the per-recipe tab are both inside one view now, so the rail, the
 * store and the coupling are gone: `Sidebar` simply finds no panel for this tab and draws no column.
 *
 * @api-declaration
 *   pluginUi (default) — id and views
 *
 * @contract
 *   assertions:
 *     purity:          pure (a lookup table; the components it names are not)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginUiModule } from '@dibbler/frontend/lib/pluginUiTypes';
import RecipesView from './RecipesView';
import MealPlanView from './MealPlanView';

const pluginUi: PluginUiModule = {
  id: 'recipes',
  views: { recipes: RecipesView, mealplan: MealPlanView },
};

export default pluginUi;
