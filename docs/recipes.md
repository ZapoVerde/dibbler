# The recipe book — landing page, recipe tabs, stages, and forks

*Design note, 2026-11-30. Phase 1 (landing page + recipe tabs) is the next build; phases 2–4 are
captured here so the data model is chosen once, with all four in view. Nothing below is built yet
except where it says "today".*

Companion to `docs/spec.md` §6.5 (the tools), `docs/shopping-list.md` (what ingredients become when
they shop), and `principles.md` §2 (the LLM reasons; a view filters and renders).

---

## What was asked for

1. A dedicated **recipes landing page**. Clicking a recipe opens the stored Dibbler recipe in its
   own **Dibbler tab** — not a URL route, not the original web page.
2. Search on the landing page, and tags that work on a phone and are themselves searchable.
3. A **recipe GitHub**: a recipe can be adjusted, forked and cloned, with changes tracked.
4. Recipes with **multiple stages** — "fry the chicken", "make the dressing", "combine" — each with
   its own ingredients, the way RecipeTin Eats presents a recipe.

The recipe itself keeps one outbound link: the page it was imported from, which opens in a real
browser tab. That is a different thing from opening the Dibbler recipe and stays where it is today.

---

## Today's shape, and the four things it can't do

| Today | Why it blocks the request |
|---|---|
| `recipes` is a master–detail view: `RecipesRail` (sidebar) lists recipes, `RecipesView` shows the selected one | A rail cannot also be a landing page, and there is no card view at all |
| One tab per view type (`useTabs.summon` focuses the existing tab) | "Open a recipe in a new tab" is impossible — there is only ever one Recipes tab |
| Selection is by **meal name** (fuzzy `get_recipe`, plus a module store) | Two tabs cannot show two recipes, and a rename desynchronises the tab |
| Ingredients are one flat list; instruction sections are steps only | A stage cannot own ingredients |
| Every recipe row is private to its `user_id` (RLS) | Nobody can see, let alone fork, another member's recipe |

Two more constraints found while investigating:

- **No deep links.** The orchestrator serves the SPA only at `/` (`coreRoutes.staticRoutes`), and the
  tab strip is the navigation model. A `/recipe/<id>` address would need a server route, a boot path
  that reads it, and a way to reconcile it with persisted tabs. Deliberately out of scope.
- **A package's UI cannot reach core chrome** (`verify-plugin-ui.mjs` rule 1). Everything below the
  landing page must be built from `ui/` primitives, `api/client`, and `lib/`, or the seam widens.

---

## Phase 1 — the landing page and recipe tabs

### The tab model gains an identity

A tab is currently identified by its **type**. It becomes identified by **(type, target)**:

```ts
export interface TabInstance {
  id: string;
  type: TabType;
  // … existing chatId / section / booksSection
  /** For a view that can be open more than once: which record it shows. Its meaning is the
   *  view's own. Absent on the landing page. */
  target?: string;
}
```

`summon` grows an optional second argument and one rule:

```ts
summon(type, opts?: { target?: string; title?: string })

// target given  → focus a tab with the same (type, target); else the normal claim-or-open path,
//                 which can never claim the targetless landing tab (it is not isClaimable)
// target absent → today's singleton behaviour: focus the targetless tab, else claim/open
```

That single rule is the whole seam, and `newTab` is deliberately not a parameter: with a target the
claim path already opens a new tab unless that exact recipe is open, because the only claimable tab
is a blank or empty-chat one. So a card click opens a tab, a second click on the same card focuses
it, and the landing page is never replaced. It needs no per-package capability declaration, because
"targetless" is already the identity an existing tab has. `title` lets the strip read the recipe's
name instead of "Recipes". A rename is handled by `onTitleChange`, a new optional view prop wired to
`updateTab`.

One detail worth stating because it is easy to get wrong: `openBlank`/`openChat` close the other chat
page, and `summon` may claim an empty chat tab in place (`isClaimable`). A recipe tab is therefore
opened from a page that already exists — the landing page — and `summon` must never focus the
targetless Recipes tab when a target was asked for. The rule above is what guarantees that: the
focus lookup is on `(type, target)`, and the targetless branch is only reached when no target was
given.

`PluginViewProps` (in `lib/pluginUiTypes.ts`) gains:

```ts
initialTarget?: string;                    // what this tab is showing, restored from storage
onTitleChange?: (title: string) => void;   // the view knows a name the strip doesn't
onOpenView?: (type, opts?: { target?; title? }) => void;  // second arg is new and optional
```

`tabModel.evictOldest` needs no change: persisted tabs already round-trip the whole object, and the
tab cap + "never evict a tab with unsaved work" rules are unaffected. A persisted Recipes tab from
before this change has no `target`, so on the first load after the deploy it is the landing page —
the migration is the absence of a field, not a converter.

`MAX_TABS` at 4 means one landing page plus three recipes; the LRU notice already explains an
eviction. Raising it to 6 is a one-line change if a week's cooking wants more.

### Which component renders what

`RecipesView.tsx` becomes a three-line dispatcher (pure presentation):

```
target present → <RecipeView recipeId={target} …>
target absent  → <RecipesLanding onOpen={…} …>
```

- `RecipesLanding.tsx` — stateful owner: loads `get_recipes`, owns the query, the tag selection, the
  favourites toggle, the sort, and the import draft. Renders the board.
- `RecipeView.tsx` — stateful owner: loads `get_recipe` + `scale_recipe` **by id**, owns the scale
  input and the just-imported raw toggle. Renders the recipe.
- `recipeBoard.ts` — pure: query tokenising, tag facets with counts, filtering, sorting. This is what
  `verify-recipes-*.mjs` can load in Node.

`RecipesRail.tsx` and `selection.ts` are deleted; `ui/registry.ts` stops declaring a `recipes` rail,
so `Sidebar` hides the column for this tab with no core edit. `updateRecipeTool`'s comment that
mentions the rail is reworded.

### The landing board

```
┌ Recipes ──────────────────────────────────── [ + Import ] ┐
│ [ Search recipes…                                       ] │  sticky
│ Tags (7)  [Italian 4] [Mains 9] [Quick 3] …      [★ Only] │
│ 12 recipes · A–Z ▾                                        │
│ ┌────────────┐ ┌────────────┐ ┌────────────┐              │
│ │ ☆ Chicken  │ │ ☆ Pad Thai │ │ ☆ …        │              │
│ │   Parm     │ │            │ │            │              │
│ │ 20m · 35m  │ │ 15m · 20m  │ │            │              │
│ │ #Italian   │ │ #Thai      │ │            │              │
│ │ source ↗   │ │ source ↗   │ │            │              │
│ └────────────┘ └────────────┘ └────────────┘              │
└───────────────────────────────────────────────────────────┘
```

- **Layout**: `Page width="wide"`, CSS grid `repeat(auto-fill, minmax(15rem, 1fr))`; one column
  below 640px. Cards use `--color-bg-raised`, `--elevation-card` and `--radius-md` — token values, not
  literals, per `ui/README.md`'s first rule.
- **A card is not one big button.** The title is a button (opens the tab); the source link is an
  anchor (real browser tab); the star is a button. Nesting any of those inside another is invalid HTML
  and was the exact bug the tab strip already fixed.
- **Search** is client-side over the loaded summaries: tokens AND-match against the name and tags,
  case- and accent-insensitive. The household library is small and the tag facet counts need every
  row anyway, so a server round-trip per keystroke would be slower and would make counting wrong.
  Ingredient-body search is a separate question (it needs SQL) and is deliberately not in phase 1.
- **Tags**: derived per render from the surviving recipes, with counts. Each tag is in one of **three**
  states, and a click walks it round them: untouched → **include** (the recipe must carry it) →
  **exclude** (the recipe must not carry it) → untouched. Includes AND together; excludes OR
  together; a tag cannot be both, because cycling is the only way to set one. This is what makes
  "anything but the slow ones" expressible — a two-state chip can only ever add requirements.
  The tag list and the result list deliberately narrow differently: excludes and the rating filter
  are **subtractive**, so the recipes they remove take their tags with them — exclude "Slow" and the
  tags only the slow recipes carried retire, because offering a chip that can only return nothing is
  offering a dead end. Includes and the search box do **not** narrow the tag list (chips that shuffle
  while you type cannot be aimed at, and an included tag must not hide the tag you want to switch to).
  A tag you have filtered on always stays, so it can be undone. Active filters are also listed in
  words below the controls ("Mains ×", "not Thai ×"), one click to remove.
- **Mobile tags**: below 769px the inline wrap becomes a `Tags (n)` button opening a centred sheet
  that holds the tag search field at the top and, for each tag, two explicit controls — `include` and
  `exclude` — each its own toggle. A cycle is the right gesture for a mouse, where the tooltip can say
  what the next click does; a thumb has no hover, so the sheet names the three states instead of
  asking anyone to remember an order. The breakpoint is the house one and
  it is read with `useWideMenuLayout()` — the same `matchMedia('(min-width: 769px)')` subscription
  `AppMenu` uses for its phone sheet, and `hooks/` is already on the package seam. Two things follow
  from reusing `Modal` rather than inventing a drawer: the panel needs
  `max-height: min(80vh, 32rem); overflow-y: auto` on its own class (the primitive has no ceiling, so
  a long tag list would otherwise run off a phone screen), and it stays the centred dialog rather
  than a bottom sheet. A bottom-sheet variant would be one CSS modifier plus a prop on `Modal`; it is
  not proposed here because nothing is lost by the centred panel.
- **Favourites and rating are two questions, two controls.** The heart is "keep this handy" — the
  existing `is_favorite`, still the quick star of the quick filter. The five stars are "how good was
  it" — a new `rating` of 1-5, or null for "not scored". A favourite need not be rated and a rated
  recipe need not be a favourite, so neither is derived from the other. Each card shows the stars
  (tappable, in place) and the heart; tapping the score you already have clears it, which is the only
  "forget this" gesture needed.
- **Rating filter**: `Any` / `4–5 stars` / `3+ stars` / `1–2 stars` / `Unrated`, in the status line
  beside the sort. Bands rather than a threshold dial: the useful questions are coarse — the good
  ones, the ones we didn't like, the ones nobody has tried. **Unrated is its own answer**, never zero:
  `4+` excludes an unrated recipe rather than ranking it worst, and "Unrated" exists so the unscored
  can be found on purpose. This is the control that answers "which recipes won't we cook again" —
  corn chowder is 1 star, and now findable.
- **The plan shows the score.** `get_meal_plan` carries each recipe's rating and star, so Thursday's
  row says "1 star" where the decision to cook it again is actually made. Read-only there: a meal is
  not rated, the dish is, and rescoring a dish changes every future view of it. Planned rows do not
  offer a control, because a plan row's job is still "which meal".
  Where width is tight — the house 560px breakpoint — the five glyphs become **"3★"**: a phone row
  already holds a name, a serving count and two actions, and the hollow stars are the only part of it
  that is not information. That is a CSS switch, not a second reading of the score; the accessible
  name is the full "3 stars" either way. The **control** never compacts, because setting a score needs
  five distinct targets.
  Ratings are whole stars. A half would be a second kind of thing to store, filter and explain, and
  "how much did we like it" has never been a question anyone answers to within half a point.
- **Import**: one dialog, two ways in — a URL field (today's `import_recipe` path) and a "paste text"
  textarea (`raw_text` is already supported by the tool and currently unreachable from the UI). On
  success, reload the board and open the new recipe's tab.
- **Empty states**: no recipes → a short "bring your first recipe in" with the import button; filters
  match nothing → "No recipes match" plus "Clear filters".
- **Sort**: A–Z (default), Newest, Best rated. Newest needs `createdAt` on `get_recipes`'s summary
  rows — `recipes_meals.created_at` already exists, so this is a one-line select change, not a
  migration. It is read as `to_char(created_at, 'YYYY-MM-DD')` so the wire value is a plain day
  string, the same convention `get_meal_plan` already uses for `planned_date`; a raw `timestamptz`
  would arrive as a full instant and reintroduce the zone question a sort does not need to answer.
  Best rated sorts highest first and puts the unrated last — unknown is not bad, but it is not scored
  either — with the name as a tie-break so the order is total.

### The recipe tab

Same detail content as `RecipesView` today, re-keyed by id and reshaped for reading:

```
Chicken Parmigiana                         ★  source ↗
prep 20 min · cook 35 min · serves 4        [ scale to 6 ]
#Italian  #Mains  #Bake

Ingredients            Instructions
…                      …
```

(The sticky stage chips drawn in the phase-3 sketch below are not part of phase 1; a phase-1 recipe
renders as today's single ingredients list and step list, under one heading each.)

- Loads by **id**: `get_recipe` and `scale_recipe` gain a `recipe_id` parameter (preferred when
  given; `meal_name` stays for chat callers, which only have a name). Without this a tab's identity
  would be a name, and a rename would break it.
- Title bar: the shared `ViewTitleBar` renders the tab title; `RecipeView` calls `onTitleChange` when
  a rename arrives from elsewhere, and lifts nothing else.
- Actions: favourite, source link, delete, print, and "Copy as text". Fork/History arrive in phase 4.
- **After delete**: the view cannot retarget its own tab (a tab's `target` is the shell's), so it
  swaps its body for a short "Recipe deleted" panel with a "Back to recipes" button that calls
  `onOpenView('recipes')` — focusing the landing tab the recipe was opened from. Closing the tab
  itself would be the view reaching into the strip, which it does not get to do. A recipe deleted
  from somewhere else (another tab, a chat turn) is the same panel, worded as "no longer exists".
- **Print**: a `@media print` block scoped to `.recipe-detail` hides app chrome (tab strip, title
  bar, sidebar, sticky form) so the browser's own "Save as PDF" produces the recipe. No server-side
  PDF tool. (Phase 3 extends the same block to keep stage headings.)
- **Copy as text / download**: `recipeToMarkdown()` in `recipeFormat.ts` (pure, testable) renders the
  recipe — meta, ingredients, numbered steps. Copy is for chat; the download is a `.md` file. Both
  are mechanical formatting, not reasoning, so they belong client-side. (Phase 3 makes it per stage.)

### Edge cases phase 1 has to answer

| Case | Behaviour |
|---|---|
| The recipe was deleted while its tab is open | `get_recipe` by id answers `found: false`; the tab renders the "no longer exists" panel and offers a button back to the board. It does not close itself — closing someone's tab is the sort of silent action the strip already refuses. |
| The recipe was renamed | `onTitleChange` updates the tab label; the tab's identity is the id, so nothing else moves. |
| Two tabs on the same recipe | Impossible through the UI (`summon` focuses the existing one) but harmless if a persisted store ever contained it: both load the same id. |
| A tab persisted from the old build | It has no `target` and opens the landing page. No converter. |
| A recipe whose only distinguishing mark is its tag set | Search covers tags, so a tag name typed into the box finds it; the tag chips remain the faster path. |
| Scaling one recipe tab while another is open | Independent: each `RecipeView` holds its own `scaled` result, which is why the scale state moves out of the shared view. |

### What has to change, file by file (phase 1)

| File | Change |
|---|---|
| `frontend/src/hooks/useTabs.ts` | `TabInstance.target`; `summon(type, opts?)`; focus keyed on `(type, target)` |
| `frontend/src/hooks/tabModel.ts` | `tabKey()` helper + the targetless/multi-instance rule, so the algebra stays testable |
| `frontend/src/lib/pluginUiTypes.ts` | `initialTarget`, `onTitleChange`, widened `onOpenView` |
| `frontend/src/App.tsx` | pass `initialTarget`, `onTitleChange`; recipes branch uses `summon` with target |
| `frontend/src/components/sidebar/Sidebar.tsx` | drop the `sidebar-fit-content` recipe branch |
| `plugins/recipes/ui/registry.ts` | drop the `recipes` rail |
| `plugins/recipes/ui/RecipesView.tsx` | becomes the dispatcher |
| `plugins/recipes/ui/RecipesLanding.tsx` + `.css` | **new** — the board |
| `plugins/recipes/ui/RecipeView.tsx` + `.css` | **new** — the recipe page (renamed/reshaped from today's detail half) |
| `plugins/recipes/ui/recipeBoard.ts` | **new** — pure query/facet/sort |
| `plugins/recipes/ui/recipeFormat.ts` | **new** — pure display + Markdown/print mapping |
| `plugins/recipes/ui/MealPlanView.tsx` | opens a planned meal by `recipeId` + target, not by selection store |
| `plugins/recipes/ui/RecipesRail.tsx`, `selection.ts` | deleted |
| `plugins/recipes/src/getRecipeTool.ts`, `scaleRecipeTool.ts`, `getRecipesTool.ts` | `recipe_id` accepted; `createdAt` in summaries |
| `plugins/recipes/ui/api-types.ts` | `createdAt`; `initialTarget` has no wire change |
| `plugins/recipes/scripts/verify-recipes-ui.mjs` | new seam assertions (dispatcher, no rail, meal plan opens by id) |
| `plugins/recipes/scripts/verify-recipes.mjs` | `recipe_id` lookups, `createdAt` |
| `frontend/scripts/verify-view-registry.mjs` (or a new `verify-tab-targets.mjs`) | `summon` identity rule, eviction untouched |
| `plugins/README.md` (§"the package owns its own store"), `docs/modularity.md` §11 row 11, `docs/spec.md` §6.5 meal-plan paragraph | the rail and the name-based selection no longer exist; a planned meal opens a recipe tab by id. These are prose that names deleted files, and the repo treats that as drift worth fixing. |

Checks to add, all runnable in Node:

1. `tabKey` / `summon` identity: a target opens a second tab, the same target focuses it, a
   targetless summon does not steal a recipe tab.
2. `recipeBoard`: token search, tag include/exclude across all three states, facet counts unaffected
   by the filters, sort by name and by date, favourites filter.
3. `recipeFormat`: Markdown has the name, meta line, every ingredient and every step once, in order,
   and survives a recipe with no times/tags. (Phase 3 adds the stage-boundary assertion.)
4. `verify-recipes-ui`: the dispatcher exists, the rail is gone, MealPlanView opens by id and never
   by name.

---

## Phase 2 — the deployment recipe library

Forking only means something if the deployment can see each other's recipes. Today `recipes_meals` is
`user_id`-scoped like a note, so nothing is shared.

- **Read everyone's, write your own.** The `recipes_meals` policy is replaced by per-command
  policies (the shape `prompt_stacks` already uses): `select` for any row, `insert/update/delete`
  where `user_id = app_current_user_id()`. `user_id` becomes the **author**, not the audience.
  `meal_plan_entries` and `shopping_logs` keep their own owner-scoped policies — a shared recipe must
  not make anyone's plan or purchase history visible. (`recipe_revisions`, when phase 4 adds it,
  follows the recipe: readable by any member, insertable only as yourself.)
- **Author names come from the tool, the way lists already do it.** `users` is the one table with no
  RLS, so `get_recipes`/`get_recipe` can `join users author on author.user_id = rm.user_id` and
  return `authorId`/`authorName` exactly as `get_lists` returns `ownerId`/`ownerName`. No new route,
  no new privilege, no `security definer` function.
- **Meal plans stay private.** `meal_plan_entries` keeps its `user_id` policy; it points at a shared
  recipe. `add_meal_plan_entry`'s name lookup therefore widens from "my recipes" to "the deployment's",
  and the card gains an author line when two members have a recipe with the same name.
- **`delete_recipe`** keeps its reference checks (meal plan, shopping log). A shared recipe someone
  else has planned must name them rather than fail with a bare FK message — the same reasoning the
  tool already applies to the caller's own meal plan. Fork lineage is phase 4's concern and adds no
  check here.
- **The tools** drop `user_id = $1` from recipe reads and keep it on writes. That is the whole
  change, and it is what makes phase 4's forks visible.

An important consequence, stated plainly because it is a behaviour change and not a bug: once the
library is shared, a member can plan a meal from someone else's recipe. `meal_plan_entries.recipe_id`
is fine with that, but the plan's own delete/clear paths must keep filtering on the plan's `user_id`,
not the recipe's — they already do, and that is the invariant to preserve in the migration's comments.

---

## Phase 3 — stages with their own ingredients

A stage is "a component of the finished dish": a name, its own ingredients, and its own steps.

### Why not simply add `ingredients` to an instruction section

The instructions jsonb already supports `{section, steps}`, and adding an optional `ingredients`
array to that shape would need no migration. It is rejected because it splits the recipe in two
places: the flat `ingredients` column would remain the union, and every writer (import, create,
update, structuring, scaling, shopping) would have to keep two representations consistent, with no
single one authoritative. The bug that produces is a scaled stage that doesn't add up to the flat list.

### The shape

One new nullable column, `recipes_meals.components jsonb`:

```jsonc
[
  { "name": "Fry the chicken",
    "ingredients": ["4 chicken thighs", "1 tbsp oil"],
    "steps": ["Pat dry and season.", "Sear skin-side down 8 minutes."] },
  { "name": "Make the dressing", "ingredients": ["…"], "steps": ["…"] }
]
```

- `components is null` → the row is a pre-stage recipe: `ingredients` and `instructions` are the
  truth, exactly as today. Legacy recipes never need rewriting to be readable.
- `components` present → it is the truth. The flat `ingredients` is **derived** (the ordered union of
  every stage) and kept in the same write for shopping and for the tools that only need a list. A
  stage is never allowed to exist without its ingredients appearing in the union.
- **A recipe with sections but no split ingredients is not a staged recipe.** `components` is written
  only when at least one stage owns at least one ingredient; otherwise the row keeps `components =
  null` and its `{section, steps}` instructions, which already render as headed groups. That rule is
  what keeps an imported RecipeTin page — five instruction sections, one flat ingredient list — from
  pretending to be five stages with empty ingredient lists, and it is checkable in one predicate
  (`hasStagedIngredients(components)`).
- `update_recipe` takes `components` as its own optional field, and when it is supplied the same call
  derives `ingredients` and `instructions` — the client never sends the union by hand, which is what
  keeps the two from drifting.
- Import leaves both as the source gave them; `get_recipe` returns `components` when present and
  today's `ingredients`/`instructions` otherwise, so a caller never has to branch for display.
- The structuring pass (`structureIngredientsWithLlm`) gains a per-stage mode: it assigns each raw
  line to one of the instruction sections, and is only asked when the sections plausibly are stages
  (more than one section). A line it cannot place goes to a final "Everything else" stage rather than
  being dropped, and if it places no line at all the recipe stays flat. Structure that comes from a
  judgment call is the LLM's job (§2); recomputing the union from it is not.
- `scale_recipe` scales each stage list with the same arithmetic (`scaleIngredients`) and returns the
  scaled union, so the stage view and the ingredient list can never disagree. Per-stage scaling is a
  second response field (`components` on the scaled result); the flat `ingredients` array keeps its
  current shape so shopping generation needs no change.
- Shopping generation walks the union, unchanged in behaviour.

### The recipe page

Each stage renders as a block: a numbered heading, that stage's ingredients, then its steps. A sticky
strip of stage chips jumps between blocks once there are two or more; below 769px (the house
breakpoint) it scrolls horizontally and each chip is a 44px target. A recipe with no stages renders
exactly as today, so the change is invisible to old recipes. The chips scroll a block into view with
`scrollIntoView({ block: 'start' })` and a `scroll-margin-top` on the block so the sticky chip strip
does not cover the heading it just jumped to.

Print and Markdown keep the stage boundary. JSON-LD export (for sharing *out*) maps stages to
`HowToSection` and the union to `recipeIngredient`; schema.org has no per-section ingredient concept,
which is the one lossy direction — and it is the same direction the import came from, so a round trip
through a recipe site loses only what the site never had. The original page is still linked.

Editing a staged recipe is a first-class action, not chat-only: the recipe page's edit mode renders
each stage as a field group (name, ingredient lines, step lines) with add/remove/reorder, and posts
the whole `components` array through `update_recipe` in one call. That keeps the "one write, one
revision" property phase 4 depends on, and means the client never has to know how the union is
derived.

---

## Phase 4 — versions and copies (built, `db/migrations/0153`)

### Two operations, not three

GitHub's vocabulary is for a hosting platform this is not: a *repo* and a *commit* become one thing
here (**version**), `branches` are what you browse, `fork`/`clone` collapse into **copy**, and there
is no merge, no pull request, no force push. What an install actually does with a recipe is one of
two things, and they are different enough to need different words:

  - **Copy** (`fork_recipe`) — a different dish. TVP tacos → fish-stick tacos. The board gets a new
    recipe that stands on its own; `forked_from_recipe_id`/`forked_from_name` record where it came
    from, and the name is stored rather than joined so lineage survives the parent being deleted.
    Batches and versions are **not** copied: "I made this twice" was true of the other one.
  - **Version** (`branch_recipe_version`) — the same dish, a different take. Star-anise bitters →
    fennel bitters. One recipe, two versions, one of which is *current*.

Modelling fish sticks as a version would leave one "Tacos" whose second version is a different food;
modelling fennel as a copy would leave two bitters with no answer to "which one is the recipe".

### A version is the revision

Versions are **frozen**. Editing the current version mints a new one; branching mints one from any
version without moving current. That collapses git's commit/branch pair into a single object, which
is what makes one list answer both "what changed?" and "which do I cook?".

  - **Numbered by creation, never by lineage.** Stew 1, 2, 3. After promoting Fennel over Stew 2 the
    next edit is Stew 4, not Stew 3 — lineage numbering would have to invent an answer for the
    abandoned detour, and creation order cannot lie about what happened.
  - **Named opt-in.** "Stew 2 · Fennel". The number is the identity; the name is decoration, and most
    versions do not need one.
  - **The note is the commit message.** "Two carrots, and the celery was woody so I halved it" is why
    the version exists, and it is what you read in the list.
  - **Snapshot is text.** `ingredients` are the raw lines, never the structured amount/unit/item form.
    Three reasons: `update_recipe` refuses structured objects back, so a structured snapshot could not
    be restored at all; first-run scaling *structures* the stored lines, which under a
    record-every-write rule would mint a version nobody wrote; and a diff of text is readable where a
    diff of JSON is not.

### What counts as a version

Create, import, edit and fork each mint one. **Starring and rating do not** — they are opinions about
the recipe, not what it is, and a history full of "starred this" buries the "two carrots" entry that
matters. Structural changes (first-run ingredient structuring) never mint either: that is the same
recipe described more precisely, and it would attribute an edit to whoever happened to scale it.

### Promote, don't merge

`promote_recipe_version` moves `current_version_id` and rewrites the recipe's own columns from the
snapshot in one statement, because every existing reader (scale, shopping, search, the board) reads
those. Nothing is copied or merged: the version already exists. Promoting what is already current is
a no-op, not an error. The old version keeps its own rating, so "I preferred the anise one" is a
version you can switch back to rather than a lost argument.

### Batches

A batch is **one making of one version**: a date and a note. It is what lets the recipe page say
"made 3×", which the meal plan cannot — a plan entry records an intention, and nothing recorded that
you actually cooked. The two counts are shown side by side and deliberately not reconciled: *planned
6 · made 3* is a fact about the deployment.

  - A batch can be logged against **any** version, not just current — the whole fennel experiment is
    making batches from a version nobody has promoted.
  - `plan_entry_id` is optional. Bitters is never planned; a curry may be cooked off-plan.
  - A version note says *why the version exists*; a batch note says *how it turned out*. Both are
    editable prose, neither is a commit message.

### The diff, and the phone

A unified diff is built for a 120-column monospace window. At 375px it scrolls sideways or wraps out
of alignment, and the `+`/`-` gutters cost width the text needs. So `recipeVersionDiff.ts` produces a
shape and the view draws it without gutters:

  - a rewritten ingredient line is **one row** — old struck and dimmed, new in normal weight, joined
    by an arrow;
  - **ingredients show the whole list** with changes marked in place, because proportion is the
    message (eight of nine unchanged means "same dish, one tweak");
  - **steps show only the changed ones**, because a step is self-contained;
  - a time or tag is a field row ("Cook time: 35 min → 40 min") since it has no line to colour.

The diff is a **disclosure, not a mode**: a row says "changes ›" and opens in place. Only one row is
open at a time on a phone (an expanded diff pushes the list away); several on a wide screen, because
comparing is the point. That is one rule keyed on the house breakpoint.

### Where it lives

| piece | file |
|---|---|
| the snapshot, the label, what counts as an edit | `plugins/recipes/src/recipeVersion.ts` |
| minting a version (shared by every writer) | `plugins/recipes/src/writeRecipeVersion.ts` |
| copy / branch / promote | `forkRecipeTool.ts`, `branchRecipeVersionTool.ts`, `promoteRecipeVersionTool.ts` |
| the version list, and batches | `getRecipeVersionsTool.ts`, `getRecipeVersionTool.ts`, `recipeBatchesTool.ts` |
| the diff, as a shape and as a drawing | `ui/recipeVersionDiff.ts`, `ui/RecipeDiffView.tsx` |
| the list, the version page, the page's panels | `ui/VersionList.tsx`, `ui/VersionView.tsx`, `ui/recipeVersionPanels.tsx` |
| the checks | `scripts/verify-recipe-versions.mjs` |

`recipeId::versionId` is a version's tab target — one string, no router, parsed in `RecipesView`.

## Sequencing, and what is deliberately not here

1. **Phase 1 — built.** Landing page, search and three-state tags, one tab per recipe, print/copy,
   and the five-star rating beside the favourite (`0151_recipe_rating.sql`).
2. **Phase 4 — built, out of order.** Versions, copies and batches (`0153_recipe_versions.sql`, eight
   tools, the diff and the version page). It shipped before phases 2 and 3 because it needs neither:
   versions of a per-member recipe work today, and a version holds whatever the recipe holds, so
   staged ingredients can be added to the snapshot shape when they exist.
3. **Phase 2 — next.** Household read access. Small migration, small tool edits; it is what makes a
   copy of *someone else's* recipe possible, which is the only part of "copy" not yet reachable.
4. **Phase 3 — after that.** Stage ingredients, and with them the snapshot growing a `components`
   field. Old versions stay valid by the same rule as old recipes: absent means flat.

Honest note on the order: versions were built first because they were the thing asked for, and the
cost of that ordering is that phase 3 has to extend the snapshot shape rather than start with it. A
version written before stages exists has no `components`, which the diff reads as "flat recipe" — the
same rule the column uses, so nothing breaks, but the diff function needs that case handled when
stages land.

Not planned: a URL per recipe; merging forks; photos on cards (no image column exists and none is
requested); ingredient-body search (needs its own SQL decision); "cook mode" ticking that persists
across sessions.

## Open questions for the person reviewing this

- **Tab cap.** 4 tabs is one landing page plus three recipes. Keep it, or raise to 6 for browsing a
  week's cooking? Raising it is a one-line change in `tabModel.ts`.
- **Fork visibility.** A fork is a normal household recipe and appears on the board with its lineage.
  The alternative — a private drafts area until it's "published" — is more faithful to Git and more
  work; not proposed.

Settled since this note was written: tags are **three-state** (off / include / exclude), decided
because "anything but the slow ones" is a filter people actually want and a two-state chip cannot
express it.

## What phase 1 will look like when it is done

Written now so the next pass has a checklist rather than a memory:

1. Recipes opens on a board of every recipe, searchable by name and tag, filterable by tag and
   favourite, sortable by name and date, on a phone as well as a desktop.
2. Clicking a card opens that recipe in a **second Dibbler tab**, leaving the board behind; clicking
   the same recipe again focuses the tab that is already open.
3. The recipe tab shows the recipe by id, scales in place, links to its source page in a real browser
   tab, and prints or copies to Markdown with its structure intact.
4. The recipes rail is gone, and nothing else in the app had to learn about a "recipe tab": the tab
   strip, `Sidebar` and `App` behave as they do for every other view.
5. A recipe can be scored 1-5 beside being favourited, the board can be filtered to the 1-2 star ones
   (the "won't cook again" list) and sorted by score, and the meal plan shows each planned meal's
   score where the decision is made.
6. `npm run verify --workspace=@dibbler/plugin-recipes` and the frontend verify chain pass, including
   the new pure-module checks for the board, the formatter and the tab identity rule.
