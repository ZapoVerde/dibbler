/**
 * @file plugins/recipes/src/shoppingListFromMealPlanTool.ts
 * @stamp 2026-11-18
 * @architectural-role IO Wrapper — turns a date range's meal plan into reconciled product rows
 * @description
 * Aggregates recipe ingredients across every meal planned in a date range, then reconciles the
 * result onto the workspace's product vocabulary (docs/shopping-list.md) instead of writing one
 * free-text row per ingredient line. Each planned meal is structured (ensureStructuredIngredients.ts,
 * lazily backfilling legacy recipes) and scaled (scaleIngredients.ts) against its own
 * meal_plan_entries.target_servings before flattening; structuring is de-duped per unique recipe_id
 * for the range, not per planned entry.
 *
 * The reconciliation is: deterministic alias match against `products`, then one batch LLM call for
 * the wordings no alias covers (canonicalizeShoppingItems.ts). That call proposes products, buying
 * units and unit factors; those are persisted (productCatalog.ts) so the next week matches without
 * asking again. reconcileShoppingLines.ts then sums per product in buying units, keeping the
 * original wordings as provenance for the parenthetical the Shopping view shows.
 *
 * **A meal is generated once.** Each entry records `shopping_generated_at` when it has been turned
 * into rows, and this tool reads only the entries in the range that have not (unless regenerate is
 * set). The previous duplicate check keyed on `status = 'pending'` on the target list, which meant
 * ticking Thursday's onions off made the whole week look ungenerated and re-added all of it; a fact
 * about the meal is the honest unit, and it also makes "I added a Friday meal to a week I already
 * shopped for" add Friday's shopping rather than the week's.
 *
 * Every row names the meals that need it in `list_items.needed_for` ([Kale Salad, Stir Fry]), because
 * a reconciled line has lost the wording that said why it is on the list. That is what makes a row
 * removable: without it, dropping "1 bunch Kale" does not say whether the kale salad or the stir fry
 * is the casualty. `raw_line` keeps the original wordings as before (the parenthetical the Shopping
 * view shows when it adds information).
 *
 * Structuring is per-recipe try/catch, not all-or-nothing: one recipe failing to structure should
 * not drop the whole week, so its ingredients contribute nothing, its meal name is surfaced via
 * mealsWithErrors, and its entry is left ungenerated so the next run retries it. A recipe that
 * structures fine but has no numeric yield is a different outcome — nothing failed and nothing is
 * retried, so it is reported as mealsWithoutServings and its entry is marked generated.
 *
 * @api-declaration
 * createGenerateShoppingListFromMealPlanTool(llm, settings) — returns the
 *   generate_shopping_list_from_meal_plan RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, LLM, reads workspace_timezone)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given), LLM, orchestrator_settings (via settings)]
 */

import { log } from '@dibbler/orchestrator/logger';
import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { classifySection } from './classifySection.js';
import { ensureStructuredIngredients } from './ensureStructuredIngredients.js';
import { scaleIngredients } from './scaleIngredients.js';
import { canonicalizeShoppingItems, type ItemToAssign } from './canonicalizeShoppingItems.js';
import { findOrCreateProduct, loadCatalog, type ProductProposal } from './productCatalog.js';
import { reconcileShoppingLines, type ResolvedAssignment } from './reconcileShoppingLines.js';
import { formatShoppingLine, normalizeProductName, normalizeUnit } from './shoppingFormat.js';
import { catalogLookup, flattenLines, groupItems, type PlannedMealIngredients } from './shoppingLines.js';
import { findOrCreateNamedList } from './shoppingListWrite.js';
import { notifyListItemChanged } from '@dibbler/orchestrator/list-item-events';
import { findOrCreateShoppingList } from './shoppingListTarget.js';
import { resolveGenerationRange, type PlanRangeArgs } from './planRange.js';
import type { RecipeIngredient } from './recipeIngredientSchema.js';

type OrchestratorSettingsStore = PluginDeps['settings'];

const DEFAULT_TIMEZONE = 'UTC';

interface ShoppingListFromMealPlanArgs extends PlanRangeArgs {
  list_name?: string;
  /** Generate again for meals already shopped for (e.g. after editing a recipe or clearing the
   *  list). Off by default, so re-running for an overlapping range adds only what is new. */
  regenerate?: boolean;
}

function isArgs(value: unknown): value is ShoppingListFromMealPlanArgs {
  if (typeof value !== 'object' || value === null) return true;
  const v = value as Record<string, unknown>;
  return (
    (v.start_date === undefined || typeof v.start_date === 'string') &&
    (v.end_date === undefined || typeof v.end_date === 'string') &&
    (v.list_name === undefined || typeof v.list_name === 'string') &&
    (v.regenerate === undefined || typeof v.regenerate === 'boolean')
  );
}

/** The parenthetical a row shows: the original wordings that produced it. */
function describeRow(provenance: string[]): string {
  return provenance.join(' + ');
}

export function createGenerateShoppingListFromMealPlanTool(
  llm: LlmProvider,
  settings: OrchestratorSettingsStore,
): RegisteredTool {
  return {
    definition: {
      name: 'generate_shopping_list_from_meal_plan',
      description:
        'Add every product needed for the meals planned in a date range to the dedicated Shopping list, reconciled into buying units. Each meal is generated once: meals already shopped for are skipped and reported, so running this again for an overlapping range adds only newly planned meals (pass regenerate: true to redo them all). Each added row names the meals that need it. Defaults to the next seven days, starting today.',
      parameters: {
        type: 'object',
        properties: {
          start_date: { type: 'string', description: 'Range start, as YYYY-MM-DD. Defaults to today.' },
          end_date: { type: 'string', description: 'Range end, as YYYY-MM-DD. Defaults to six days after the start.' },
          list_name: { type: 'string', description: 'Optional: add to this list instead of the dedicated Shopping list.' },
          regenerate: {
            type: 'boolean',
            description: 'Also generate for meals already shopped for. Omit for the normal "add what is new" behaviour.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isArgs(args)) {
        throw new Error(
          'generate_shopping_list_from_meal_plan: start_date/end_date/list_name, if given, must be strings, and regenerate must be a boolean',
        );
      }
      const timezone = (await settings.get('workspace_timezone')) ?? DEFAULT_TIMEZONE;
      // A rolling seven days from today, so a Saturday shop for Sunday–Wednesday covers the coming
      // week rather than just Saturday. An explicit start_date/end_date is honoured as given.
      const { startDate, endDate } = resolveGenerationRange(args as ShoppingListFromMealPlanArgs, timezone);
      const range = { from: startDate, to: endDate };
      const regenerate = (args as ShoppingListFromMealPlanArgs).regenerate === true;

      const planned = await ctx.db.query<{
        plan_entry_id: string;
        recipe_id: string;
        meal_name: string;
        planned_date: string;
        meal_label: string | null;
        ingredients: unknown[];
        servings: string | null;
        base_servings: number | null;
        target_servings: number | null;
        ingredient_structure_version: number | null;
        shopping_generated_at: string | null;
      }>(
        `select mpe.plan_entry_id, mpe.planned_date, mpe.meal_label, mpe.shopping_generated_at,
                rm.recipe_id, rm.meal_name, rm.ingredients, rm.servings, rm.base_servings,
                mpe.target_servings, rm.ingredient_structure_version
         from meal_plan_entries mpe
         join recipes_meals rm on rm.recipe_id = mpe.recipe_id
         where mpe.user_id = $1 and mpe.planned_date between $2 and $3
         order by mpe.planned_date, mpe.meal_label nulls first`,
        [ctx.userId, startDate, endDate],
      );

      const alreadyGenerated = regenerate ? [] : planned.filter((meal) => meal.shopping_generated_at !== null);
      const toGenerate = regenerate ? planned : planned.filter((meal) => meal.shopping_generated_at === null);

      if (toGenerate.length === 0) {
        // Nothing to add, but name the list honestly: the dedicated one may have been adopted from
        // an existing "Grocery List", so the sentence in the UI must not invent "Shopping List".
        const existingList = await ctx.db.query<{ name: string }>(
          `select name from lists where user_id = $1 and is_shopping limit 1`,
          [ctx.userId],
        );
        return {
          listName: (args as ShoppingListFromMealPlanArgs).list_name ?? existingList[0]?.name ?? 'Shopping List',
          range,
          itemsAdded: [],
          itemsSkipped: [],
          mealsConsidered: planned.length,
          mealsAlreadyGenerated: alreadyGenerated.map((meal) => meal.meal_name),
          mealsWithErrors: [],
          mealsWithoutServings: [],
        };
      }

      const structuredByRecipe = new Map<string, { ingredients: RecipeIngredient[]; baseServings: number | null } | null>();
      const mealsWithErrors: string[] = [];
      const mealsWithoutServings: string[] = [];
      const generatedEntries: string[] = [];
      const mealIngredientLists: PlannedMealIngredients[] = [];

      for (const meal of toGenerate) {
        if (!structuredByRecipe.has(meal.recipe_id)) {
          try {
            structuredByRecipe.set(
              meal.recipe_id,
              await ensureStructuredIngredients(ctx.db, llm, {
                recipeId: meal.recipe_id,
                ingredients: meal.ingredients,
                servings: meal.servings,
                baseServings: meal.base_servings,
                ingredientStructureVersion: meal.ingredient_structure_version,
              }),
            );
          } catch (err) {
            log.error(`ingredient structuring failed for "${meal.meal_name}" (recipe_id ${meal.recipe_id}) — excluded from this shopping list`, err);
            structuredByRecipe.set(meal.recipe_id, null);
            mealsWithErrors.push(meal.meal_name);
          }
        }

        const structured = structuredByRecipe.get(meal.recipe_id);
        if (!structured) continue; // structuring failed: left ungenerated, retried next run
        if (structured.baseServings === null) {
          // Nothing to scale against, so this meal contributes no rows. Marked generated anyway:
          // re-deriving its ingredients every run would pay the structuring call each time for an
          // answer that is already known, and `regenerate: true` redoes it once the recipe is fixed.
          log.warn(`"${meal.meal_name}" has no serving count, so it contributed nothing to the shopping list`);
          mealsWithoutServings.push(meal.meal_name);
          generatedEntries.push(meal.plan_entry_id);
          continue;
        }
        const targetServings = meal.target_servings ?? structured.baseServings;
        mealIngredientLists.push({
          mealName: meal.meal_name,
          planEntryId: meal.plan_entry_id,
          ingredients: scaleIngredients(structured.ingredients, targetServings / structured.baseServings),
        });
        generatedEntries.push(meal.plan_entry_id);
      }

      const lines = flattenLines(mealIngredientLists);
      const byItem = groupItems(lines);
      const catalog = await loadCatalog(ctx.db, ctx.userId);
      const lookup = catalogLookup(catalog);
      const assignments = new Map<string, ResolvedAssignment>();
      const unmatched: ItemToAssign[] = [];
      for (const [key, entry] of byItem) {
        const product = lookup.get(key);
        if (product) assignments.set(key, { product, estimatedUnits: [] });
        else unmatched.push(entry);
      }

      if (unmatched.length > 0) {
        const proposals = await canonicalizeShoppingItems(llm, unmatched, catalog);
        for (let i = 0; i < unmatched.length; i++) {
          const entry = unmatched[i]!;
          const proposal = proposals[i]!;
          const previous = lookup.get(normalizeProductName(proposal.productName));
          const knownUnits = new Set(Object.keys(previous?.unitFactors ?? {}));
          const proposalForCatalog: ProductProposal = {
            name: proposal.productName,
            buyingUnit: proposal.buyingUnit,
            factors: proposal.factors,
            pantry: proposal.pantry,
            alias: entry.item,
          };
          const product = await findOrCreateProduct(ctx.db, ctx.userId, proposalForCatalog);
          assignments.set(normalizeProductName(entry.item), {
            product,
            estimatedUnits: Object.keys(proposal.factors).filter((unit) => !knownUnits.has(normalizeUnit(unit))),
          });
          lookup.set(normalizeProductName(entry.item), product);
          lookup.set(normalizeProductName(product.name), product);
        }
      }

      const reconciled = reconcileShoppingLines(lines, assignments);

      const target = (args as ShoppingListFromMealPlanArgs).list_name
        ? { listId: await findOrCreateNamedList(ctx.db, ctx.userId, (args as ShoppingListFromMealPlanArgs).list_name!), name: (args as ShoppingListFromMealPlanArgs).list_name! }
        : await findOrCreateShoppingList(ctx.db, ctx.userId);

      const listRow = await ctx.db.query<{ section_order: string[] }>(`select section_order from lists where list_id = $1`, [
        target.listId,
      ]);
      const sectionOrder = listRow[0]?.section_order ?? [];

      const pending = await ctx.db.query<{
        item_id: string;
        product_id: string | null;
        raw_line: string | null;
        needed_for: string[];
        needed_for_entry_ids: string[];
      }>(
        `select item_id, product_id, raw_line, needed_for, needed_for_entry_ids
           from list_items where list_id = $1 and status = 'pending' and archived_at is null`,
        [target.listId],
      );
      const pendingByProduct = new Map(pending.filter((row) => row.product_id).map((row) => [row.product_id!, row]));

      const itemsAdded: string[] = [];
      const itemsSkipped: string[] = [];

      for (const item of reconciled) {
        const displayName = formatShoppingLine(item.amountBase, item.buyingUnit, item.productName, item.estimated);
        const provenance = describeRow(item.provenance);
        const pendingRow = pendingByProduct.get(item.productId);

        if (pendingRow) {
          // Already on the list: do not add a second line, but do make the existing one name every
          // entry that needs it, so it stays removable once the week has moved on. raw_line keeps
          // the wordings it already had (the amounts are summed into item_name); it is filled in
          // only when the row was added by hand and has no wording yet.
          const missingIds = item.entryIds.filter((id) => !pendingRow.needed_for_entry_ids.includes(id));
          const missingLabels = item.meals.filter((meal) => !pendingRow.needed_for.includes(meal));
          const rawLine = pendingRow.raw_line ?? provenance;
          if (missingIds.length > 0 || missingLabels.length > 0 || rawLine !== pendingRow.raw_line) {
            const mergedLabels = [...pendingRow.needed_for, ...missingLabels];
            const mergedIds = [...pendingRow.needed_for_entry_ids, ...missingIds];
            await ctx.db.query(
              `update list_items set raw_line = $2, needed_for = $3, needed_for_entry_ids = $4 where item_id = $1`,
              [pendingRow.item_id, rawLine, mergedLabels, mergedIds],
            );
            pendingRow.needed_for = mergedLabels;
            pendingRow.needed_for_entry_ids = mergedIds;
            pendingRow.raw_line = rawLine;
          }
          itemsSkipped.push(displayName);
          continue;
        }

        let section: string | null = null;
        if (sectionOrder.length > 0) {
          try {
            section = await classifySection(llm, sectionOrder, item.productName);
          } catch (err) {
            log.error(`section classification failed for "${item.productName}" on list ${target.listId} (item still added, unsectioned)`, err);
          }
        }

        const inserted = await ctx.db.query<{ item_id: string }>(
          `insert into list_items (list_id, user_id, item_name, section, product_id, amount, unit, amount_base, estimated, raw_line, needed_for, needed_for_entry_ids)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning item_id`,
          [
            target.listId,
            ctx.userId,
            displayName,
            section,
            item.productId,
            item.amountBase,
            item.buyingUnit,
            item.amountBase,
            item.estimated,
            provenance,
            item.meals,
            item.entryIds,
          ],
        );
        // Announced, not pushed: whoever mirrors list_items subscribes to this. The insert has
        // already committed at this point, which is what makes the notification safe to fire here.
        notifyListItemChanged({
          kind: 'upserted',
          ownerUserId: ctx.userId,
          item: {
            itemId: inserted[0]!.item_id,
            itemName: displayName,
            listName: target.name,
            status: 'pending',
            completedAt: null,
          },
        });
        itemsAdded.push(displayName);
      }

      // Only entries that actually contributed are marked: a structuring failure leaves its entry
      // ungenerated, so the next run retries it instead of silently never shopping for that meal.
      if (generatedEntries.length > 0) {
        await ctx.db.query(
          `update meal_plan_entries set shopping_generated_at = now()
           where user_id = $1 and plan_entry_id = any($2::uuid[])`,
          [ctx.userId, generatedEntries],
        );
      }

      return {
        listName: target.name,
        // The window this run actually covered, echoed back so the view can name the dates rather
        // than say "this week" — with a rolling window, which days those are is not something a
        // person can infer from the day they clicked.
        range,
        itemsAdded,
        itemsSkipped,
        mealsConsidered: planned.length,
        mealsAlreadyGenerated: alreadyGenerated.map((meal) => meal.meal_name),
        mealsWithErrors,
        // Structured but unscalable: the recipe parsed, it just has no numeric yield. Named apart
        // from mealsWithErrors because nothing failed and nothing is retried.
        mealsWithoutServings,
      };
    },
  };
}
