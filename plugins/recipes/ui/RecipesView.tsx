/**
 * @file plugins/recipes/ui/RecipesView.tsx
 * @stamp 2026-11-30
 * @architectural-role Pure Presentation — dispatches the Recipes view between its board and one recipe
 * @description
 * The Recipes view is three pages behind one tab type. With no `target` it is the library board
 * (RecipesLanding); with a target it is that one recipe (RecipeView); with a `recipeId::versionId`
 * target it is one version (VersionView). The shell decides which by handing over
 * `TabInstance.target`, so this file's whole job is to read it and pick.
 *
 * The version form lives here, in the target, rather than as a mode inside RecipeView because
 * viewing a version must not mean becoming it: the recipe page always shows the current version, and
 * an experiment is a separate tab with its own banner and its own "Make current". A mode would make
 * "which am I looking at?" a question about remembered state; a target makes it a question about
 * which tab is in front.
 *
 * Why a dispatcher rather than two view types: the tab type is what the menu, the catalogue and the
 * persisted tab all name, and "Recipes" is one destination whether it is showing the board or a
 * recipe. Two types would put the same destination in the menu twice or make one of them
 * unreachable. The target is the tab's own state, so one type with an optional target is the honest
 * shape.
 *
 * `onOpen` is where the second half of the feature lives: the board does not navigate in place, it
 * asks the shell to open the recipe in its own tab. That is what makes two recipes comparable side by
 * side, and it is why the board stays mounted behind them.
 *
 * @api-declaration
 * RecipesView (default) — props: apiKey, active, initialTarget, onOpenView, onTitleChange.
 *
 * @contract
 *   assertions:
 *     purity:          pure (chooses a child; the children do the IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { SummonableType } from '@dibbler/frontend/hooks/useTabs';
import RecipesLanding, { type RecipeRef } from './RecipesLanding';
import RecipeView from './RecipeView';
import VersionView from './VersionView';

interface RecipesViewProps {
  apiKey: string | null;
  /** True while this tab is the visible one; drives the board's own re-read. */
  active?: boolean;
  /** The recipe this tab is showing; absent on the board. */
  initialTarget?: string;
  onOpenView?: (type: SummonableType, opts?: { target?: string; title?: string }) => void;
  onTitleChange?: (title: string) => void;
}

export default function RecipesView({
  apiKey,
  active = true,
  initialTarget,
  onOpenView,
  onTitleChange,
}: RecipesViewProps) {
  // `recipeId::versionId` is a version in its own tab. The separator is `::` because a recipe id is a
  // uuid and a version id is a uuid: neither can contain a colon, so the split is unambiguous without
  // escaping, and a client only ever builds it in one place (this package's own links).
  const versionSplit = initialTarget?.split('::');
  if (versionSplit && versionSplit.length === 2 && versionSplit[0] && versionSplit[1]) {
    return (
      <VersionView
        apiKey={apiKey}
        recipeId={versionSplit[0]}
        versionId={versionSplit[1]}
        onOpenView={onOpenView}
      />
    );
  }

  if (initialTarget) {
    return (
      <RecipeView
        apiKey={apiKey}
        recipeId={initialTarget}
        onOpenView={onOpenView}
        onTitleChange={onTitleChange}
      />
    );
  }

  return (
    <RecipesLanding
      apiKey={apiKey}
      active={active}
      onOpen={(recipe: RecipeRef) =>
        onOpenView?.('recipes', { target: recipe.recipeId, title: recipe.mealName })
      }
    />
  );
}
