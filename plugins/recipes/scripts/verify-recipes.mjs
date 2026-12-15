// Proves all eleven tools end to end through info/registerTools (the real loader contract), using a
// stateful fake Postgres pool (recipes_meals/meal_plan_entries/lists/list_items),
// a fake LLM provider for the forced-schema extraction path, and a stubbed global fetch for the
// URL-import path — including a real-shaped schema.org/Recipe JSON-LD fixture (mirroring what was
// verified live against an actual recipetineats.com page) so the deterministic parse path is
// proven against realistic markup, not just a hand-simplified shape.

import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { subscribeToListItems } from '@dibbler/orchestrator/list-item-events';
import { info, registerTools } from '../dist/index.js';
import {
  addDays,
  isoDateInZone,
  resolveGenerationRange,
  resolvePlanRange,
  shiftWeek,
  weekEnd,
  weekStart,
} from '../dist/planRange.js';

// The household zone and serving default are read live on every call (workspace_timezone,
// default_recipe_servings). An unset store is the documented "no preference" state, which is what
// these runs already assumed back when the tools used the server's own clock.
function createFakeSettings(values = {}) {
  const store = new Map(Object.entries(values));
  return {
    async get(key) {
      return store.get(key);
    },
    async set(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      return store.delete(key);
    },
  };
}

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const recipesMeals = [];
  const recipeVersions = [];
  const mealPlanEntries = [];
  const shoppingLogs = [];
  const lists = [];
  const listItems = [];
  const products = [];
  const productAliases = [];
  /** Every statement the tools issued, oldest first — for asserting the shape a tool asked the
   *  database for (e.g. that a DATE is requested as text). */
  const queries = [];
  let recipeCounter = 0;
  let planEntryCounter = 0;
  let listCounter = 0;
  let itemCounter = 0;
  let productCounter = 0;

  let versionCounter = 0;

  return {
    recipesMeals,
    recipeVersions,
    mealPlanEntries,
    shoppingLogs,
    lists,
    listItems,
    products,
    productAliases,
    queries,
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql, params });
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };

          // Versions: every create/import/update now mints one. The number is computed from the rows
          // already there, exactly as the real statement does.
          if (sql.startsWith('insert into recipe_versions')) {
            const [recipeId, name, note, snapshot, parentVersionId, authorId] = params;
            const used = recipeVersions.filter((v) => v.recipe_id === recipeId).map((v) => v.version_no);
            const version_no = used.length === 0 ? 1 : Math.max(...used) + 1;
            const version_id = `version-${++versionCounter}`;
            recipeVersions.push({
              version_id,
              recipe_id: recipeId,
              version_no,
              name,
              note,
              snapshot: JSON.parse(snapshot),
              parent_version_id: parentVersionId,
              author_id: authorId,
            });
            return { rows: [{ version_id, version_no }] };
          }
          if (sql.startsWith('update recipes_meals set current_version_id')) {
            const [versionId, recipeId] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId);
            if (recipe) recipe.current_version_id = versionId;
            return { rows: [] };
          }

          if (sql.startsWith('insert into recipes_meals')) {
            const [userId, mealName, ingredients, instructions, tags, prepTime, cookTime, servings, sourceUrl] = params;
            const recipe_id = `recipe-${++recipeCounter}`;
            recipesMeals.push({
              recipe_id,
              user_id: userId,
              meal_name: mealName,
              ingredients: JSON.parse(ingredients),
              instructions: JSON.parse(instructions),
              tags,
              prep_time: prepTime,
              cook_time: cookTime,
              servings,
              base_servings: null,
              source_url: sourceUrl,
              is_favorite: false,
              rating: null,
              ingredient_structure_version: null,
            });
            return { rows: [{ recipe_id }] };
          }

          // ensureStructuredIngredients.ts / structureNewRecipeBestEffort's persistence call —
          // checked before the generic 'update recipes_meals set' branch below, which it would
          // otherwise also match (same prefix).
          if (sql === 'update recipes_meals set ingredients = $1, base_servings = $2, ingredient_structure_version = $3 where recipe_id = $4') {
            const [ingredients, baseServings, structureVersion, recipeId] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId);
            if (recipe) {
              recipe.ingredients = JSON.parse(ingredients);
              recipe.base_servings = baseServings;
              recipe.ingredient_structure_version = structureVersion;
            }
            return { rows: [] };
          }

          // update_recipe reads the current version before writing, so the version it mints can name
          // the one it replaced. This fake predates versions; the answer is "whatever the row says".
          if (sql.startsWith('select current_version_id from recipes_meals where recipe_id')) {
            const [recipeId, u] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            return { rows: recipe ? [{ current_version_id: recipe.current_version_id ?? null }] : [] };
          }

          if (sql.startsWith('update recipes_meals set')) {
            const [recipeId, userId, ...rest] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === userId);
            if (!recipe) return { rows: [] };
            // sets order matches updateRecipeTool.ts: mealName?, ingredients?, instructions?, tags?, prepTime?, cookTime?, servings?, isFavorite?, rating?, base_servings?
            let i = 0;
            if (sql.includes('meal_name = $')) recipe.meal_name = rest[i++];
            if (sql.includes('ingredients = $')) recipe.ingredients = JSON.parse(rest[i++]);
            if (sql.includes('instructions = $')) recipe.instructions = JSON.parse(rest[i++]);
            if (sql.includes('tags = $')) recipe.tags = rest[i++];
            if (sql.includes('prep_time = $')) recipe.prep_time = rest[i++];
            if (sql.includes('cook_time = $')) recipe.cook_time = rest[i++];
            if (sql.includes('servings = $')) recipe.servings = rest[i++];
            if (sql.includes('is_favorite = $')) recipe.is_favorite = rest[i++];
            if (sql.includes('rating = $')) recipe.rating = rest[i++];
            if (sql.includes('base_servings = $')) recipe.base_servings = rest[i++];
            return {
              rows: [
                {
                  recipe_id: recipe.recipe_id,
                  meal_name: recipe.meal_name,
                  ingredients: recipe.ingredients,
                  instructions: recipe.instructions,
                  tags: recipe.tags,
                  prep_time: recipe.prep_time,
                  cook_time: recipe.cook_time,
                  servings: recipe.servings,
                  base_servings: recipe.base_servings,
                  is_favorite: recipe.is_favorite,
                  rating: recipe.rating ?? null,
                },
              ],
            };
          }

          if (sql.includes('unnest(tags)')) {
            const [userId, tag] = params;
            const rows = recipesMeals
              .filter((r) => r.user_id === userId && r.tags.some((t) => t.toLowerCase() === tag.toLowerCase()))
              .sort((a, b) => a.meal_name.localeCompare(b.meal_name))
              .map((r) => ({ ...r, created_on: r.created_on ?? '2026-07-23' }));
            return { rows };
          }
          if (sql.startsWith('select recipe_id, meal_name, tags, prep_time, cook_time, servings, base_servings, is_favorite,')) {
            const [userId] = params;
            return {
              rows: recipesMeals
                .filter((r) => r.user_id === userId)
                .sort((a, b) => a.meal_name.localeCompare(b.meal_name))
                .map((r) => ({ ...r, rating: r.rating ?? null, created_on: r.created_on ?? '2026-07-23' })),
            };
          }

          // get_recipe by id — the Recipes tab's own lookup. Checked before the name match below,
          // which is what the id form must never fall through to.
          if (sql.includes('where rm.user_id = $1 and rm.recipe_id = $2')) {
            const [userId, recipeId] = params;
            const match = recipesMeals.find((r) => r.user_id === userId && r.recipe_id === recipeId);
            return { rows: match ? [match] : [] };
          }

          if (sql.includes('rm.ingredients, rm.instructions, rm.tags') || sql.includes('ingredients, instructions, tags')) {
            const [userId, likePattern, exact] = params;
            const needle = likePattern.replace(/%/g, '').toLowerCase();
            const match = recipesMeals
              .filter((r) => r.user_id === userId && r.meal_name.toLowerCase().includes(needle))
              .sort((a, b) => (a.meal_name.toLowerCase() === exact.toLowerCase() ? -1 : 1))[0];
            return { rows: match ? [match] : [] };
          }

          // scale_recipe's narrower select (no instructions/tags). It does not join the version
          // table, so its id form is unprefixed.
          if (sql.startsWith('select recipe_id, meal_name, ingredients, servings, base_servings, ingredient_structure_version')) {
            if (sql.includes('where user_id = $1 and recipe_id = $2')) {
              const [userId, recipeId] = params;
              const match = recipesMeals.find((r) => r.user_id === userId && r.recipe_id === recipeId);
              return { rows: match ? [match] : [] };
            }
            const [userId, likePattern, exact] = params;
            const needle = likePattern.replace(/%/g, '').toLowerCase();
            const match = recipesMeals
              .filter((r) => r.user_id === userId && r.meal_name.toLowerCase().includes(needle))
              .sort((a, b) => (a.meal_name.toLowerCase() === exact.toLowerCase() ? -1 : 1))[0];
            return { rows: match ? [match] : [] };
          }

          if (sql.startsWith('select recipe_id, meal_name from recipes_meals')) {
            const [userId, likePattern, exact] = params;
            const needle = likePattern.replace(/%/g, '').toLowerCase();
            const match = recipesMeals
              .filter((r) => r.user_id === userId && r.meal_name.toLowerCase().includes(needle))
              .sort((a, b) => (a.meal_name.toLowerCase() === exact.toLowerCase() ? -1 : 1))[0];
            return { rows: match ? [{ recipe_id: match.recipe_id, meal_name: match.meal_name }] : [] };
          }

          if (sql.includes('select mpe.plan_entry_id, mpe.meal_label, mpe.recipe_id, rm.meal_name')) {
            // lower(meal_label) is not distinct from $3 — the label comparison happens on its key,
            // exactly like the real query (mealLabel.ts).
            const [userId, plannedDate, mealLabelKey] = params;
            const match = mealPlanEntries.find(
              (e) =>
                e.user_id === userId &&
                e.planned_date === plannedDate &&
                (e.meal_label === null ? null : e.meal_label.toLowerCase()) === (mealLabelKey ?? null),
            );
            const recipe = match ? recipesMeals.find((r) => r.recipe_id === match.recipe_id) : null;
            return {
              rows: match
                ? [{ plan_entry_id: match.plan_entry_id, meal_label: match.meal_label ?? null, recipe_id: match.recipe_id, meal_name: recipe.meal_name }]
                : [],
            };
          }
          // move_meal_plan_entry's lookup of the entry being moved.
          if (sql.includes('mpe.meal_label, mpe.recipe_id, rm.meal_name')) {
            const [planEntryId, userId] = params;
            const entry = mealPlanEntries.find((e) => e.plan_entry_id === planEntryId && e.user_id === userId);
            if (!entry) return { rows: [] };
            const recipe = recipesMeals.find((r) => r.recipe_id === entry.recipe_id);
            return {
              rows: [
                {
                  plan_entry_id: entry.plan_entry_id,
                  planned_date: entry.planned_date,
                  meal_label: entry.meal_label ?? null,
                  recipe_id: entry.recipe_id,
                  meal_name: recipe.meal_name,
                },
              ],
            };
          }
          // move_meal_plan_entry's lookup of whatever already occupies the target slot.
          if (sql.includes('and mpe.plan_entry_id <> $4')) {
            const [userId, plannedDate, mealLabelKey, movingId] = params;
            const match = mealPlanEntries.find(
              (e) =>
                e.user_id === userId &&
                e.planned_date === plannedDate &&
                e.plan_entry_id !== movingId &&
                (e.meal_label === null ? null : e.meal_label.toLowerCase()) === (mealLabelKey ?? null),
            );
            if (!match) return { rows: [] };
            const recipe = recipesMeals.find((r) => r.recipe_id === match.recipe_id);
            return { rows: [{ plan_entry_id: match.plan_entry_id, meal_name: recipe.meal_name }] };
          }
          // move_meal_plan_entry's update.
          if (sql.startsWith('update meal_plan_entries set planned_date = $2')) {
            const [planEntryId, plannedDate, mealLabel, userId] = params;
            const entry = mealPlanEntries.find((e) => e.plan_entry_id === planEntryId && e.user_id === userId);
            if (entry) {
              entry.planned_date = plannedDate;
              entry.meal_label = mealLabel ?? null;
            }
            return { rows: [] };
          }
          if (sql.startsWith('update meal_plan_entries')) {
            if (sql.includes('shopping_generated_at = now()')) {
              const [userId, planEntryIds] = params;
              for (const entry of mealPlanEntries) {
                if (entry.user_id === userId && planEntryIds.includes(entry.plan_entry_id)) {
                  entry.shopping_generated_at = new Date().toISOString();
                }
              }
              return { rows: [] };
            }
            const [planEntryId, recipeId, targetServings, recipeChanged] = params;
            const entry = mealPlanEntries.find((e) => e.plan_entry_id === planEntryId);
            if (entry) {
              entry.recipe_id = recipeId;
              entry.target_servings = targetServings ?? null;
              if (recipeChanged) entry.shopping_generated_at = null;
            }
            return { rows: [] };
          }
          if (sql.startsWith('insert into meal_plan_entries')) {
            const [userId, recipeId, plannedDate, mealLabel, targetServings] = params;
            mealPlanEntries.push({
              plan_entry_id: `plan-${++planEntryCounter}`,
              user_id: userId,
              recipe_id: recipeId,
              planned_date: plannedDate,
              meal_label: mealLabel ?? null,
              target_servings: targetServings ?? null,
              shopping_generated_at: null,
            });
            return { rows: [] };
          }

          // clear_meal_plan_day: delete every entry on a date, or one slot on it.
          if (sql.includes('$3::boolean is false')) {
            const [userId, plannedDate, onlySlot, mealLabelKey] = params;
            const doomed = mealPlanEntries.filter(
              (e) =>
                e.user_id === userId &&
                e.planned_date === plannedDate &&
                (!onlySlot || (e.meal_label === null ? null : e.meal_label.toLowerCase()) === (mealLabelKey ?? null)),
            );
            const rows = doomed.map((e) => {
              const recipe = recipesMeals.find((r) => r.recipe_id === e.recipe_id);
              return {
                plan_entry_id: e.plan_entry_id,
                meal_label: e.meal_label ?? null,
                meal_name: recipe.meal_name,
                shopping_generated_at: e.shopping_generated_at ?? null,
              };
            });
            for (const e of doomed) {
              const idx = mealPlanEntries.indexOf(e);
              if (idx !== -1) mealPlanEntries.splice(idx, 1);
            }
            return { rows };
          }
          if (sql.startsWith('delete from meal_plan_entries')) {
            const [planEntryId, userId] = params;
            const idx = mealPlanEntries.findIndex((e) => e.plan_entry_id === planEntryId && e.user_id === userId);
            if (idx === -1) return { rows: [] };
            const [removed] = mealPlanEntries.splice(idx, 1);
            const recipe = recipesMeals.find((r) => r.recipe_id === removed.recipe_id);
            return {
              rows: [
                {
                  plan_entry_id: removed.plan_entry_id,
                  planned_date: removed.planned_date,
                  meal_label: removed.meal_label ?? null,
                  meal_name: recipe.meal_name,
                  shopping_generated_at: removed.shopping_generated_at ?? null,
                },
              ],
            };
          }

          // clearShoppingForEntry's lookup: pending shopping rows for one plan entry, by id, with
          // the label match as the fallback for rows written before entry ids existed.
          if (sql.includes('$2 = any(li.needed_for_entry_ids)')) {
            const [userId, planEntryId, mealName] = params;
            const rows = listItems
              .filter(
                (i) =>
                  i.user_id === userId &&
                  i.status === 'pending' &&
                  !i.archived_at &&
                  ((i.needed_for_entry_ids ?? []).includes(planEntryId) ||
                    ((i.needed_for_entry_ids ?? []).length === 0 && (i.needed_for ?? []).includes(mealName))),
              )
              .map((i) => ({
                item_id: i.item_id,
                needed_for: i.needed_for ?? [],
                needed_for_entry_ids: i.needed_for_entry_ids ?? [],
                item_name: i.item_name,
                added_by: i.added_by ?? null,
              }));
            return { rows };
          }
          // clearShoppingForEntry's label lookup for the entries that remain.
          if (sql.includes('select mpe.plan_entry_id, rm.meal_name')) {
            const [userId, planEntryIds] = params;
            const rows = [];
            for (const id of planEntryIds) {
              const entry = mealPlanEntries.find((e) => e.plan_entry_id === id && e.user_id === userId);
              if (!entry) continue;
              const recipe = recipesMeals.find((r) => r.recipe_id === entry.recipe_id);
              rows.push({ plan_entry_id: entry.plan_entry_id, meal_name: recipe.meal_name });
            }
            return { rows };
          }
          if (sql.includes("set needed_for = '{}', needed_for_entry_ids = '{}'")) {
            const [itemId] = params;
            const item = listItems.find((i) => i.item_id === itemId);
            if (item) {
              item.needed_for = [];
              item.needed_for_entry_ids = [];
            }
            return { rows: [] };
          }
          if (sql.startsWith('update list_items set needed_for = $2, needed_for_entry_ids = $3')) {
            const [itemId, neededFor, entryIds] = params;
            const item = listItems.find((i) => i.item_id === itemId);
            if (item) {
              item.needed_for = neededFor;
              item.needed_for_entry_ids = entryIds;
            }
            return { rows: [] };
          }
          if (sql.startsWith('delete from list_items where item_id = $1 returning item_id')) {
            const [itemId] = params;
            const idx = listItems.findIndex((i) => i.item_id === itemId);
            if (idx === -1) return { rows: [] };
            const [removed] = listItems.splice(idx, 1);
            return { rows: [{ item_id: removed.item_id }] };
          }

          if (sql.includes('mpe.shopping_generated_at')) {
            const [userId, start, end] = params;
            const rows = mealPlanEntries
              .filter((e) => e.user_id === userId && e.planned_date >= start && e.planned_date <= end)
              .map((e) => {
                const recipe = recipesMeals.find((r) => r.recipe_id === e.recipe_id);
                return {
                  plan_entry_id: e.plan_entry_id,
                  planned_date: e.planned_date,
                  meal_label: e.meal_label,
                  shopping_generated_at: e.shopping_generated_at ?? null,
                  recipe_id: recipe.recipe_id,
                  meal_name: recipe.meal_name,
                  ingredients: recipe.ingredients,
                  servings: recipe.servings,
                  base_servings: recipe.base_servings ?? null,
                  target_servings: e.target_servings ?? null,
                  ingredient_structure_version: recipe.ingredient_structure_version ?? null,
                };
              })
              .sort(
                (a, b) =>
                  a.planned_date.localeCompare(b.planned_date) ||
                  (a.meal_label ?? '').localeCompare(b.meal_label ?? ''),
              );
            return { rows };
          }

          if (sql.includes('rm.meal_name, rm.recipe_id')) {
            const [userId, start, end] = params;
            const rows = mealPlanEntries
              .filter((e) => e.user_id === userId && e.planned_date >= start && e.planned_date <= end)
              .map((e) => {
                const recipe = recipesMeals.find((r) => r.recipe_id === e.recipe_id);
                return {
                  plan_entry_id: e.plan_entry_id,
                  planned_date: e.planned_date,
                  meal_label: e.meal_label,
                  meal_name: recipe.meal_name,
                  recipe_id: recipe.recipe_id,
                  target_servings: e.target_servings ?? null,
                  // The plan carries the recipe's score and star so a row can say "we didn't like
                  // this last time". Read from the recipe, never stored on the plan.
                  rating: recipe.rating ?? null,
                  is_favorite: recipe.is_favorite ?? false,
                };
              })
              .sort(
                (a, b) =>
                  a.planned_date.localeCompare(b.planned_date) ||
                  (a.meal_label ?? '').localeCompare(b.meal_label ?? '') ||
                  0,
              );
            return { rows };
          }

          if (sql.startsWith('select planned_date from meal_plan_entries')) {
            const [recipeId, userId] = params;
            const rows = mealPlanEntries
              .filter((e) => e.recipe_id === recipeId && e.user_id === userId)
              .map((e) => ({ planned_date: e.planned_date }));
            return { rows };
          }
          if (sql.startsWith('select count(*)::text as count from shopping_logs')) {
            const [recipeId, userId] = params;
            const count = shoppingLogs.filter((l) => l.recipe_id === recipeId && l.user_id === userId).length;
            return { rows: [{ count: String(count) }] };
          }
          if (sql.startsWith('delete from recipes_meals')) {
            const [recipeId, userId] = params;
            const idx = recipesMeals.findIndex((r) => r.recipe_id === recipeId && r.user_id === userId);
            if (idx === -1) return { rows: [] };
            const [removed] = recipesMeals.splice(idx, 1);
            return { rows: [{ recipe_id: removed.recipe_id, meal_name: removed.meal_name }] };
          }

          if (sql.startsWith('select rm.recipe_id, rm.meal_name, rm.ingredients')) {
            const [userId, start, end] = params;
            const rows = mealPlanEntries
              .filter((e) => e.user_id === userId && e.planned_date >= start && e.planned_date <= end)
              .map((e) => {
                const recipe = recipesMeals.find((r) => r.recipe_id === e.recipe_id);
                return {
                  recipe_id: recipe.recipe_id,
                  meal_name: recipe.meal_name,
                  ingredients: recipe.ingredients,
                  servings: recipe.servings,
                  base_servings: recipe.base_servings ?? null,
                  target_servings: e.target_servings ?? null,
                  ingredient_structure_version: recipe.ingredient_structure_version ?? null,
                };
              });
            return { rows };
          }

          if (sql.includes('select section_order from lists where list_id')) {
            const [listId] = params;
            const list = lists.find((l) => l.list_id === listId);
            return { rows: list ? [{ section_order: list.section_order ?? [] }] : [] };
          }
          if (sql.startsWith('select name from lists where user_id = $1 and is_shopping')) {
            const [userId] = params;
            const match = lists.find((l) => l.user_id === userId && l.is_shopping);
            return { rows: match ? [{ name: match.name }] : [] };
          }
          if (sql.includes('select list_id, name from lists where user_id = $1 and is_shopping')) {
            const [userId] = params;
            const match = lists.find((l) => l.user_id === userId && l.is_shopping);
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.includes('lower(name) in (\'shopping list\', \'grocery list\')')) {
            const [userId] = params;
            const match = lists
              .filter((l) => l.user_id === userId && ['shopping list', 'grocery list'].includes(l.name.toLowerCase()))
              .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))[0];
            return { rows: match ? [{ list_id: match.list_id, name: match.name }] : [] };
          }
          if (sql.startsWith('update lists set is_shopping = true')) {
            const [retention, listId] = params;
            const list = lists.find((l) => l.list_id === listId);
            if (list) {
              list.is_shopping = true;
              list.done_retention_days = retention;
            }
            return { rows: [] };
          }
          if (sql.startsWith('select list_id from lists')) {
            const [userId, name] = params;
            const match = lists.find((l) => l.user_id === userId && l.name.toLowerCase() === name.toLowerCase());
            return { rows: match ? [{ list_id: match.list_id }] : [] };
          }
          if (sql.startsWith('insert into lists')) {
            const [userId, name] = params;
            const list_id = `list-${++listCounter}`;
            const isShopping = sql.includes('is_shopping');
            lists.push({
              list_id,
              user_id: userId,
              name,
              section_order: [],
              is_shopping: isShopping,
              done_retention_days: isShopping ? params[2] ?? 3 : null,
              created_at: `2026-07-23T00:00:${String(listCounter).padStart(2, '0')}Z`,
            });
            return { rows: [{ list_id, name }] };
          }
          if (sql.includes('select item_id, product_id, raw_line, needed_for, needed_for_entry_ids')) {
            const [listId] = params;
            return {
              rows: listItems
                .filter((i) => i.list_id === listId && i.status === 'pending' && !i.archived_at)
                .map((i) => ({
                  item_id: i.item_id,
                  product_id: i.product_id ?? null,
                  raw_line: i.raw_line ?? null,
                  needed_for: i.needed_for ?? [],
                  needed_for_entry_ids: i.needed_for_entry_ids ?? [],
                })),
            };
          }
          if (sql.startsWith('update list_items set raw_line = $2, needed_for = $3, needed_for_entry_ids = $4')) {
            const [itemId, rawLine, neededFor, entryIds] = params;
            const item = listItems.find((i) => i.item_id === itemId);
            if (item) {
              item.raw_line = rawLine;
              item.needed_for = neededFor;
              item.needed_for_entry_ids = entryIds;
            }
            return { rows: [] };
          }
          if (sql.includes('select product_id from list_items')) {
            const [listId] = params;
            return { rows: listItems.filter((i) => i.list_id === listId && i.status === 'pending' && !i.archived_at && i.product_id).map((i) => ({ product_id: i.product_id })) };
          }
          if (sql.includes('from products where user_id = $1 order by created_at')) {
            const [userId] = params;
            return { rows: products.filter((p) => p.user_id === userId).map((p) => ({ ...p })) };
          }
          if (sql.includes('select product_id, alias from product_aliases where user_id = $1')) {
            const [userId] = params;
            return { rows: productAliases.filter((a) => a.user_id === userId).map((a) => ({ product_id: a.product_id, alias: a.alias })) };
          }
          if (sql.includes('from products p')) {
            const [userId, key] = params;
            const found = products.find(
              (p) =>
                p.user_id === userId &&
                (p.name.toLowerCase() === key || productAliases.some((a) => a.product_id === p.product_id && a.alias === key)),
            );
            return { rows: found ? [{ product_id: found.product_id, name: found.name, buying_unit: found.buying_unit, unit_factors: found.unit_factors, pantry: found.pantry }] : [] };
          }
          if (sql.includes('insert into products')) {
            const [userId, name, buyingUnit, factors, pantry] = params;
            const existing = products.find((p) => p.user_id === userId && p.name.toLowerCase() === name.toLowerCase());
            if (existing) return { rows: [] };
            const product_id = `product-${++productCounter}`;
            const record = {
              product_id,
              user_id: userId,
              name,
              buying_unit: buyingUnit,
              unit_factors: factors ? JSON.parse(factors) : {},
              pantry: pantry ?? false,
            };
            products.push(record);
            return { rows: [{ ...record }] };
          }
          if (sql.includes('from products where user_id = $1 and lower(name) = $2')) {
            const [userId, key] = params;
            const found = products.find((p) => p.user_id === userId && p.name.toLowerCase() === key);
            return { rows: found ? [{ product_id: found.product_id, name: found.name, buying_unit: found.buying_unit, unit_factors: found.unit_factors, pantry: found.pantry }] : [] };
          }
          if (sql.includes('update products set unit_factors')) {
            const [factors, productId] = params;
            const product = products.find((p) => p.product_id === productId);
            if (product) product.unit_factors = { ...product.unit_factors, ...JSON.parse(factors) };
            return { rows: [] };
          }
          if (sql.includes('insert into product_aliases')) {
            const [productId, userId, alias] = params;
            if (!productAliases.some((a) => a.user_id === userId && a.alias === alias)) {
              productAliases.push({ product_id: productId, user_id: userId, alias });
            }
            return { rows: [] };
          }
          if (sql.includes('update products set buying_unit')) {
            const [buyingUnit, productId] = params;
            const product = products.find((p) => p.product_id === productId);
            if (product) product.buying_unit = buyingUnit;
            return { rows: [] };
          }
          if (sql.startsWith('select item_name from list_items')) {
            const [listId] = params;
            return { rows: listItems.filter((i) => i.list_id === listId && i.status === 'pending').map((i) => ({ item_name: i.item_name })) };
          }
          if (sql.startsWith('insert into list_items')) {
            const [listId, userId, itemName, section, productId, amount, unit, amountBase, estimated, rawLine, neededFor, neededForEntryIds] = params;
            const item_id = `item-${++itemCounter}`;
            listItems.push({
              item_id,
              list_id: listId,
              user_id: userId,
              item_name: itemName,
              section: section ?? null,
              status: 'pending',
              product_id: productId ?? null,
              amount: amount ?? null,
              unit: unit ?? null,
              amount_base: amountBase ?? null,
              estimated: estimated ?? false,
              raw_line: rawLine ?? null,
              needed_for: neededFor ?? [],
              needed_for_entry_ids: neededForEntryIds ?? [],
              archived_at: null,
            });
            return { rows: [{ item_id }] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// A safe, generic response for structureIngredientsWithLlm.ts's forced structure_ingredients call
// — every ingredient line comes back non-scalable, using the original line text as `item`, so
// aggregateScaledIngredients.ts still dedupes/names items exactly the way tests written before the
// structuring feature already expect (e.g. "flour" in, "flour" out). baseServings is a fixed
// nonzero placeholder: shoppingListFromMealPlanTool.ts's ratio always resolves to 1 in these tests
// (no meal_plan_entries.target_servings is ever set), so its actual value never affects scaling —
// it only has to be non-null so the recipe doesn't get skipped as "no discoverable serving count".
const FAKE_STRUCTURED_BASE_SERVINGS = 4;

function defaultStructureIngredientsResponse(messages) {
  const content = messages[1].content;
  const ingredientsSection = content.split('Ingredients:\n')[1] ?? '';
  const items = ingredientsSection
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^\d+\.\s*/, ''));
  return {
    lines: items.map((item) => ({ amount: null, unit: null, item, modifier: null, scalable: false })),
    baseServings: FAKE_STRUCTURED_BASE_SERVINGS,
  };
}

function defaultCanonicalizeResponse(messages) {
  const content = messages[1].content;
  const section = content.split('Ingredients to reconcile:\n')[1] ?? '';
  const items = section
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^\d+\.\s+"([^"]*)"/);
      return match ? match[1] : line;
    });
  return { items: items.map((item) => ({ productName: item, buyingUnit: 'each', factors: {}, pantry: false })) };
}

function createFakeLlm(responder, structureResponse = defaultStructureIngredientsResponse) {  const calls = [];
  return {
    name: 'fake',
    calls,
    async complete(messages, _tools, options) {
      calls.push({ messages, options });
      // create_recipe/import_recipe (best-effort, eager) and scale_recipe/shopping-list
      // (required, lazy) all funnel through this one forced tool — handled generically here so
      // every test's own `responder` only ever has to answer for extraction/classification, the
      // calls it actually cares about. A test can supply its own structureResponse to exercise a
      // particular structuring outcome (e.g. no discoverable base servings).
      if (options.forceTool === 'structure_ingredients') {
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [{ id: `call-${calls.length}`, name: 'structure_ingredients', arguments: structureResponse(messages) }],
        };
      }
      // The reconciliation call is answered generically too: one product per wording, buying unit
      // "each". Tests that care about unit merging seed their own products/factors instead.
      if (options.forceTool === 'canonicalize_shopping_items') {
        return {
          message: { role: 'assistant', content: '' },
          toolCalls: [
            { id: `call-${calls.length}`, name: 'canonicalize_shopping_items', arguments: defaultCanonicalizeResponse(messages) },
          ],
        };
      }
      return { message: { role: 'assistant', content: '' }, toolCalls: [{ id: 'call-1', name: options.forceTool, arguments: responder(messages) }] };
    },
  };
}


const RECIPE_JSON_LD_HTML = `<html><head>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'Article', headline: 'irrelevant' },
    {
      '@type': 'Recipe',
      name: 'Test Tacos',
      recipeIngredient: ['2 cups flour', '1 onion, diced', '1 tsp salt'],
      recipeInstructions: [
        { '@type': 'HowToSection', name: 'Filling:', itemListElement: [{ '@type': 'HowToStep', text: 'Cook the onion.' }] },
      ],
      recipeYield: ['4'],
      prepTime: 'PT10M',
      cookTime: 'PT20M',
      recipeCategory: ['Mains'],
      recipeCuisine: ['Mexican'],
      keywords: 'tacos, dinner',
    },
  ],
})}</script>
</head><body>whatever</body></html>`;

const NO_MARKUP_HTML = `<html><body><h1>Grandma's Soup</h1><p>2 cups broth</p><p>Boil it for 10 minutes.</p></body></html>`;

assert(info.id === 'recipes' && /^[a-z0-9_-]+$/.test(info.id), 'info.id is present and matches the id format pluginLoader.ts requires');

// --- the default week is the household's week, not the server's (planRange.ts) ----------------
// The bug this guards: both meal-plan tools used `new Date().toISOString().slice(0, 10)`, so a UTC
// server flipped to tomorrow hours before the household did, and a west-of-UTC household lost the
// meals it was about to cook from "this week".
{
  // 23:30 UTC on Jan 1 is already Jan 2 in Kiritimati (UTC+14) and still Jan 1 in UTC-12.
  const instant = new Date('2026-01-01T23:30:00Z');
  assert(isoDateInZone(instant, 'Pacific/Kiritimati') === '2026-01-02', 'a far-east zone has already rolled into the next day');
  assert(isoDateInZone(instant, 'Etc/GMT+12') === '2026-01-01', 'a far-west zone is still on the same day');

  // Jan 2 2026 is a Friday, so the household's week is the Sunday before it: Dec 28.
  const kiritimati = resolvePlanRange({}, 'Pacific/Kiritimati', instant);
  assert(kiritimati.startDate === '2025-12-28', 'the default range starts on the household’s Sunday');
  assert(kiritimati.endDate === '2026-01-03', 'and ends on the following Saturday');
  assert(weekStart('2026-01-02') === '2025-12-28', 'a Friday belongs to the week that began the Sunday before');
  assert(weekStart('2026-01-04') === '2026-01-04', 'a Sunday is its own week start');
  assert(weekEnd('2026-01-02') === '2026-01-03', 'the week ends on Saturday');
  assert(addDays(weekStart('2026-11-18'), -7) === '2026-11-08', 'stepping a week back keeps the same weekday');
  assert(shiftWeek('2026-11-18', 1) === '2026-11-22', 'stepping forward lands on the next Sunday');

  // Generation is a rolling seven days from today, not the calendar week. The case that decided
  // it: shopping on a Saturday for Sunday-to-Wednesday. A week-aligned window answered Saturday with
  // just Saturday; a rolling one answers Saturday-to-Friday, which covers the meals being bought for.
  const generation = resolveGenerationRange({}, 'Pacific/Kiritimati', instant);
  assert(generation.startDate === '2026-01-02', 'a shopping run starts at the household’s today');
  assert(generation.endDate === '2026-01-08', 'and covers seven days from today, not the Sun–Sat week');

  const saturdayShop = resolveGenerationRange({}, 'UTC', new Date('2026-11-21T09:00:00Z'));
  assert(
    saturdayShop.startDate === '2026-11-21' && saturdayShop.endDate === '2026-11-27',
    'shopping on Saturday covers Saturday through Friday, so the coming week’s meals are included',
  );
  assert(
    saturdayShop.startDate <= '2026-11-22' && saturdayShop.endDate >= '2026-11-25',
    'which spans Sunday to Wednesday — the meals someone shops on Saturday for',
  );

  const explicitGeneration = resolveGenerationRange({ start_date: '2025-12-28' }, 'Pacific/Kiritimati', instant);
  assert(
    explicitGeneration.startDate === '2025-12-28' && explicitGeneration.endDate === '2026-01-03',
    'an explicit past start is honoured, because re-shopping a past week is a real thing to want',
  );
  assert(
    resolveGenerationRange({ start_date: '2026-01-01', end_date: '2026-01-20' }, 'UTC', instant).endDate === '2026-01-20',
    'and an explicit end widens the window to whatever was asked for',
  );

  const explicit = resolvePlanRange({ start_date: '2026-03-01' }, 'UTC', instant);
  assert(
    explicit.endDate === '2026-03-07',
    'an explicit start still gets a seven-day window (the end defaults from the start, not from today)',
  );
  assert(addDays('2026-02-28', 1) === '2026-03-01', 'day arithmetic crosses a month boundary correctly');

  // Across a DST boundary the window is still seven calendar days rather than 6 days and 23 hours.
  assert(
    resolvePlanRange({ start_date: '2026-03-28' }, 'America/New_York', instant).endDate === '2026-04-03',
    'a window spanning a DST transition is still seven calendar days',
  );
}

const userId = '11111111-1111-1111-1111-111111111111';

// --- import_recipe: raw_text goes straight to the LLM extraction path ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({
    mealName: 'Grandma Soup',
    ingredients: ['2 cups broth', 'noodles'],
    instructions: ['Boil the broth.', 'Add noodles.'],
    tags: ['Soup'],
    prepTime: '5 min',
    cookTime: '15 min',
  }));
  const announced = [];
  const unsubscribeAnnounced = subscribeToListItems((change) => announced.push(change));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  assert(tools.length === 22, 'registerTools returns exactly twenty-two tools');
  const registry = createToolRegistry(tools);
  for (const name of [
    'import_recipe',
    'create_recipe',
    'get_recipes',
    'get_recipe',
    'update_recipe',
    'delete_recipe',
    'add_meal_plan_entry',
    'remove_meal_plan_entry',
    'get_meal_plan',
    'generate_shopping_list_from_meal_plan',
    'scale_recipe',
    'get_recipe_versions',
    'get_recipe_version',
    'branch_recipe_version',
    'promote_recipe_version',
    'fork_recipe',
    'list_recipe_batches',
    'add_recipe_batch',
    'delete_recipe_batch',
  ]) {
    assert(registry.definitions().some((d) => d.name === name), `${name} is registered`);
  }

  const result = await db.withUserScope(userId, (session) =>
    registry.get('import_recipe').handler({ raw_text: 'broth, noodles, boil it' }, { userId, db: session }),
  );
  assert(llm.calls.filter((c) => c.options.forceTool === 'extract_recipe').length === 1, 'raw_text import called the LLM extraction path');
  assert(llm.calls.some((c) => c.options.forceTool === 'structure_ingredients'), 'the imported recipe was also best-effort structured');
  assert(result.mealName === 'Grandma Soup', 'the LLM-extracted recipe was inserted');
  assert(pool.recipesMeals[0].ingredients.length === 2, 'ingredients were stored as a parsed array');
  assert(pool.recipesMeals[0].source_url === null, 'no source_url is recorded for a raw_text import');
  assert(typeof pool.recipesMeals[0].base_servings === 'number', 'structuring persisted a base_servings for the newly-imported recipe');
}

// --- import_recipe: url with real-shaped schema.org/Recipe JSON-LD takes the deterministic path ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => {
    throw new Error('LLM should not be called when JSON-LD parsing succeeds');
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(RECIPE_JSON_LD_HTML, { status: 200 });
  try {
    const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
    const registry = createToolRegistry(tools);
    const result = await db.withUserScope(userId, (session) =>
      registry.get('import_recipe').handler({ url: 'https://example.com/tacos' }, { userId, db: session }),
    );
    assert(result.mealName === 'Test Tacos', 'the schema.org Recipe node was parsed deterministically');
    const stored = pool.recipesMeals[0];
    assert(stored.ingredients.length === 3, 'ingredients were taken verbatim as flat strings, not decomposed');
    assert(stored.instructions[0].section === 'Filling:' && stored.instructions[0].steps[0] === 'Cook the onion.', 'HowToSection grouping was preserved');
    assert(stored.tags.includes('Mains') && stored.tags.includes('Mexican') && stored.tags.includes('tacos'), 'category/cuisine/keywords were folded into tags');
    assert(stored.prep_time === '10 min' && stored.cook_time === '20 min', 'ISO 8601 durations were humanized');
    assert(stored.source_url === 'https://example.com/tacos', 'the source URL is recorded');
    assert(
      llm.calls.length === 1 && llm.calls[0].options.forceTool === 'structure_ingredients',
      'the LLM was never asked to extract (deterministic parse succeeded) but was still used for best-effort structuring afterward',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- import_recipe: url with no JSON-LD falls back to the LLM path over the page's stripped text ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm((messages) => {
    const sourceText = messages[1].content;
    if (!sourceText.includes("Grandma's Soup")) throw new Error('expected stripped page text to reach the LLM');
    return { mealName: "Grandma's Soup", ingredients: ['2 cups broth'], instructions: ['Boil it.'], tags: [] };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(NO_MARKUP_HTML, { status: 200 });
  try {
    const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
    const registry = createToolRegistry(tools);
    const result = await db.withUserScope(userId, (session) =>
      registry.get('import_recipe').handler({ url: 'https://example.com/soup' }, { userId, db: session }),
    );
    assert(llm.calls.filter((c) => c.options.forceTool === 'extract_recipe').length === 1, 'a page with no JSON-LD falls back to the LLM path');
    assert(llm.calls.some((c) => c.options.forceTool === 'structure_ingredients'), 'the fallback-extracted recipe was also best-effort structured');
    assert(result.mealName === "Grandma's Soup", 'the LLM-fallback recipe was inserted');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- import_recipe: args validation rejects neither-or-both ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'x', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
  const registry = createToolRegistry(tools);
  for (const badArgs of [{}, { url: 'https://a', raw_text: 'b' }]) {
    try {
      await db.withUserScope(userId, (session) => registry.get('import_recipe').handler(badArgs, { userId, db: session }));
      assert(false, `import_recipe rejects ${JSON.stringify(badArgs)}`);
    } catch {
      assert(true, `import_recipe rejects ${JSON.stringify(badArgs)}`);
    }
  }
}

// --- create_recipe: structured fields inserted directly (no extraction call), but still
// best-effort structures ingredients/base_servings afterward, same as import_recipe ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => {
    throw new Error('create_recipe must never call the LLM for extraction — it already has structured fields');
  });
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
  const registry = createToolRegistry(tools);
  const createTool = registry.get('create_recipe');

  const result = await db.withUserScope(userId, (session) =>
    createTool.handler(
      {
        mealName: 'Weeknight Stir Fry',
        ingredients: ['2 chicken breasts', '1 bell pepper'],
        instructions: ['Slice everything.', 'Stir fry over high heat.'],
        tags: ['Quick'],
        prepTime: '10 min',
      },
      { userId, db: session },
    ),
  );
  assert(
    llm.calls.length === 1 && llm.calls[0].options.forceTool === 'structure_ingredients',
    'create_recipe never calls the LLM for extraction — only once, best-effort, to structure ingredients',
  );
  assert(result.mealName === 'Weeknight Stir Fry' && result.ingredientCount === 2, 'create_recipe stores the given fields directly');
  const stored = pool.recipesMeals.find((r) => r.recipe_id === result.recipeId);
  assert(stored.source_url === null, 'create_recipe records no source_url — nothing was imported');
  assert(stored.prep_time === '10 min' && stored.cook_time === null, 'create_recipe stores given optional fields and defaults omitted ones to null');

  const untagged = await db.withUserScope(userId, (session) =>
    createTool.handler({ mealName: 'Toast', ingredients: ['bread'], instructions: ['Toast it.'] }, { userId, db: session }),
  );
  assert(untagged.tags.length === 0, 'create_recipe defaults tags to an empty array when omitted');

  for (const badArgs of [{ mealName: 'No ingredients', ingredients: [], instructions: [] }, { ingredients: ['x'], instructions: [] }]) {
    try {
      await db.withUserScope(userId, (session) => createTool.handler(badArgs, { userId, db: session }));
      assert(false, `create_recipe rejects ${JSON.stringify(badArgs)}`);
    } catch {
      assert(true, `create_recipe rejects ${JSON.stringify(badArgs)}`);
    }
  }
}

// --- update_recipe: partial-patch semantics and cross-user isolation ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => {
    throw new Error('update_recipe must never call the LLM for extraction/classification');
  });
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
  const registry = createToolRegistry(tools);
  const createTool = registry.get('create_recipe');
  const updateTool = registry.get('update_recipe');
  const otherUserId = '22222222-2222-2222-2222-222222222222';

  const created = await db.withUserScope(userId, (session) =>
    createTool.handler({ mealName: 'Draft Curry', ingredients: ['curry paste'], instructions: ['Simmer.'], tags: ['Thai'] }, { userId, db: session }),
  );
  const callsAfterSeedCreate = llm.calls.length; // one best-effort structuring call from create_recipe above

  const updated = await db.withUserScope(userId, (session) =>
    updateTool.handler({ recipe_id: created.recipeId, ingredients: ['curry paste', 'coconut milk'] }, { userId, db: session }),
  );
  assert(updated.found === true && updated.ingredients.length === 2, 'update_recipe changes only the given field');
  assert(updated.mealName === 'Draft Curry', 'update_recipe leaves an unspecified field untouched');
  assert(updated.ingredientsParsed === false, 'a text ingredients edit reports ingredientsParsed: false, not a failed write');
  assert(
    updated.ingredients.every((i) => i.amount === null && i.scalable === false),
    'the unparsed response normalizes to null amounts/scalable false until the lazy re-parse',
  );

  const updateMissing = await db.withUserScope(userId, (session) =>
    updateTool.handler({ recipe_id: 'does-not-exist', mealName: 'x' }, { userId, db: session }),
  );
  assert(updateMissing.found === false, 'update_recipe reports not-found for a missing recipe rather than throwing');

  const crossUserUpdate = await db.withUserScope(otherUserId, (session) =>
    updateTool.handler({ recipe_id: created.recipeId, mealName: 'Hijacked' }, { userId: otherUserId, db: session }),
  );
  assert(crossUserUpdate.found === false, 'update_recipe cannot modify another user\'s recipe');

  try {
    await db.withUserScope(userId, (session) => updateTool.handler({ recipe_id: created.recipeId }, { userId, db: session }));
    assert(false, 'update_recipe rejects a call with no fields to change');
  } catch {
    assert(true, 'update_recipe rejects a call with no fields to change');
  }

  assert(llm.calls.length === callsAfterSeedCreate, 'update_recipe itself never calls the LLM (only the seed create_recipe call above did)');
}

// --- scale_recipe: a recipe with no numeric serving count is still parsed and persisted, and the
// response carries the parsed ingredients even though it reports scaled: false ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const parsingResponse = (messages) => {
    const content = messages[1].content;
    const items = (content.split('Ingredients:\n')[1] ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(/^\d+\.\s*/, ''));
    return {
      lines: items.map((item) => ({ amount: 2, unit: 'each', item, modifier: null, scalable: true })),
      baseServings: null,
    };
  };
  const llm = createFakeLlm(
    () => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }),
    parsingResponse,
  );
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
  const registry = createToolRegistry(tools);
  const recipe = {
    recipe_id: 'seed-no-base',
    user_id: userId,
    meal_name: 'Bottle Bitters',
    ingredients: ['240 ml rum', '1 small cinnamon stick'],
    instructions: [],
    tags: [],
    prep_time: null,
    cook_time: null,
    servings: '1 x ~250 ml bottle',
    base_servings: null,
    source_url: null,
    is_favorite: false,
    ingredient_structure_version: 1,
  };
  pool.recipesMeals.push(recipe);

  const result = await db.withUserScope(userId, (session) =>
    registry.get('scale_recipe').handler({ meal_name: 'Bottle Bitters' }, { userId, db: session }),
  );
  assert(result.found === true && result.scaled === false, 'a recipe with no numeric serving count still reports scaled: false');
  assert(result.ingredients?.length === 2, 'scale_recipe returns the parsed ingredients even when it cannot scale');
  assert(
    result.ingredients.every((i) => i.amount === 2 && i.scalable === true),
    'the returned ingredients are the freshly parsed ones, not the legacy nulls',
  );
  assert(
    recipe.base_servings === null && recipe.ingredient_structure_version === 1,
    'the parse was persisted while base_servings stayed null',
  );
  assert(Array.isArray(recipe.ingredients) && typeof recipe.ingredients[0] === 'object', 'the stored ingredients are now structured objects');
}

// --- get_recipes / get_recipe, and the meal-plan + shopping-list flow, sharing one populated pool ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const announced = [];
  const unsubscribeAnnounced = subscribeToListItems((change) => announced.push(change));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  const insertRecipe = (mealName, ingredients, tags = []) =>
    pool.recipesMeals.push({
      recipe_id: `seed-${mealName}`,
      user_id: userId,
      meal_name: mealName,
      ingredients,
      instructions: [],
      tags,
      prep_time: null,
      cook_time: null,
      servings: null,
      base_servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });

  insertRecipe('Chicken Parmigiana', ['chicken breast', 'flour', 'onion'], ['Italian', 'Mains']);
  insertRecipe('Pancakes', ['flour', 'eggs', 'milk'], ['Breakfast']);
  // Only one of the two recipes has a source page — the other exercises the null-sourceUrl path
  // on the recipe itself (the meal plan no longer carries a source URL at all).
  pool.recipesMeals.find((r) => r.meal_name === 'Chicken Parmigiana').source_url = 'https://example.com/chicken-parmigiana';

  // --- get_recipes ---
  const all = await call('get_recipes', {});
  assert(all.length === 2, 'get_recipes lists every recipe for the user');
  assert(
    all.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.createdAt)),
    'get_recipes returns createdAt as a Y-M-D day, which is what the board’s "Newest" sort reads',
  );
  const italianOnly = await call('get_recipes', { tag: 'italian' });
  assert(italianOnly.length === 1 && italianOnly[0].mealName === 'Chicken Parmigiana', 'get_recipes filters case-insensitively by tag');

  // --- get_recipe ---
  const found = await call('get_recipe', { meal_name: 'pancakes' });
  assert(found.found === true && found.ingredients.length === 3, 'get_recipe finds a recipe case-insensitively with full detail');
  assert(found.ingredientsParsed === false, 'get_recipe marks a still-text recipe as ingredientsParsed: false');
  const notFound = await call('get_recipe', { meal_name: 'nonexistent dish' });
  assert(notFound.found === false, 'get_recipe returns found:false rather than throwing for no match');

  // The id form is what an open Recipes tab uses: a tab is keyed on the record, and a name is not an
  // identity once a recipe can be renamed.
  const pancakes = pool.recipesMeals.find((r) => r.meal_name === 'Pancakes');
  const byId = await call('get_recipe', { recipe_id: pancakes.recipe_id });
  assert(byId.found === true && byId.mealName === 'Pancakes', 'get_recipe reads a recipe by id');
  const goneById = await call('get_recipe', { recipe_id: 'deleted-recipe-id' });
  assert(
    goneById.found === false && goneById.recipeId === 'deleted-recipe-id',
    'a deleted id is found:false (echoing the id) so an open tab can say the recipe is gone',
  );
  const scaleById = await call('scale_recipe', { recipe_id: pancakes.recipe_id, target_servings: 4 });
  assert(
    scaleById.found === true && scaleById.recipeId === pancakes.recipe_id,
    'scale_recipe accepts an id, so a recipe tab can scale without knowing the name',
  );

  // Both forms at once is a caller mistake, not something to guess between.
  let bothRejected = false;
  try {
    await call('get_recipe', { meal_name: 'pancakes', recipe_id: pancakes.recipe_id });
  } catch {
    bothRejected = true;
  }
  assert(bothRejected, 'get_recipe refuses meal_name and recipe_id together');

  // --- rating: a considered score beside the quick star ------------------------------------
  // Null is "not rated", never a low score: a fresh recipe comes back null, a rating of 1 survives
  // as 1, and clearing it puts null back rather than 0.
  assert(found.rating === null, 'a recipe that has never been rated comes back rating: null');
  const rated = await call('update_recipe', { recipe_id: pancakes.recipe_id, rating: 4 });
  assert(rated.found === true && rated.rating === 4, 'update_recipe sets a rating and returns it');
  const reread = await call('get_recipe', { recipe_id: pancakes.recipe_id });
  assert(reread.rating === 4, 'and get_recipe reads it back, so a tab shows what was written');
  const lowScore = await call('update_recipe', { recipe_id: pancakes.recipe_id, rating: 1 });
  assert(lowScore.rating === 1, 'a score of 1 is stored as 1, not mistaken for a falsy "no rating"');
  const cleared = await call('update_recipe', { recipe_id: pancakes.recipe_id, rating: null });
  assert(cleared.rating === null, 'rating: null clears the score rather than writing 0');
  const summariesWithRating = await call('get_recipes', {});
  assert(
    summariesWithRating.every((r) => 'rating' in r),
    'get_recipes carries the rating, so the board can filter and sort on it without a second read',
  );
  assert(
    summariesWithRating.find((r) => r.recipeId === pancakes.recipe_id).rating === null,
    'and the row that was cleared reads null there too',
  );

  // The star and the score are independent: rating a recipe must not star it, and starring it must
  // not invent a score.
  await call('update_recipe', { recipe_id: pancakes.recipe_id, isFavorite: true });
  const starredOnly = await call('get_recipe', { recipe_id: pancakes.recipe_id });
  assert(starredOnly.isFavorite === true && starredOnly.rating === null, 'starring a recipe leaves its rating alone');

  // Out of range is a caller mistake the tool refuses, rather than a value the database has to catch.
  for (const bad of [0, 6, 2.5]) {
    let rejected = false;
    try {
      await call('update_recipe', { recipe_id: pancakes.recipe_id, rating: bad });
    } catch {
      rejected = true;
    }
    assert(rejected, `update_recipe refuses a rating of ${bad}`);
  }

  // The recipe owns the outbound pointer to the page it came from; the meal plan links in to the
  // recipe instead of out to the web.
  const sourced = await call('get_recipe', { meal_name: 'Chicken Parmigiana' });
  assert(sourced.sourceUrl === 'https://example.com/chicken-parmigiana', 'get_recipe returns the recipe source_url for its "view original" link');
  assert(found.sourceUrl === null, 'a recipe with no source page returns sourceUrl: null');

  // --- add_meal_plan_entry: unknown recipe ---
  const unknownPlan = await call('add_meal_plan_entry', { meal_name: 'nonexistent dish', planned_date: '2026-12-25' });
  assert(unknownPlan.planned === false, 'planning a nonexistent recipe fails softly');

  // --- add_meal_plan_entry: the Christmas scenario — breakfast + lunch planned, no dinner ---
  await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-12-25', meal_label: 'Breakfast' });
  await call('add_meal_plan_entry', { meal_name: 'Chicken Parmigiana', planned_date: '2026-12-25', meal_label: 'Lunch' });
  assert(pool.mealPlanEntries.filter((e) => e.planned_date === '2026-12-25').length === 2, 'two differently-labeled entries coexist on the same date');

  // --- add_meal_plan_entry: default dinner (no label), then replanning replaces it ---
  const firstPlan = await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-12-20' });
  assert(firstPlan.replaced === false && firstPlan.mealLabel === null, 'a plain plan entry defaults to no label (implied dinner)');
  const replacedPlan = await call('add_meal_plan_entry', { meal_name: 'Chicken Parmigiana', planned_date: '2026-12-20' });
  assert(replacedPlan.replaced === true, 'replanning the same date/label replaces rather than duplicates');
  assert(pool.mealPlanEntries.filter((e) => e.planned_date === '2026-12-20' && e.meal_label === null).length === 1, 'only one entry exists for that date/label after replanning');

  // --- add_meal_plan_entry: the label's spelling is not part of the slot's identity ---
  await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-12-22', meal_label: 'Dinner' });
  const caseVariedAgain = await call('add_meal_plan_entry', { meal_name: 'Chicken Parmigiana', planned_date: '2026-12-22', meal_label: ' dinner ' });
  assert(
    caseVariedAgain.replaced === true && caseVariedAgain.mealLabel === 'Dinner',
    '" dinner " replans the existing "Dinner" slot instead of creating a second entry',
  );
  assert(
    pool.mealPlanEntries.filter((e) => e.planned_date === '2026-12-22').length === 1,
    'and exactly one entry exists for that date afterwards',
  );
  const blankLabel = await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-12-23', meal_label: '   ' });
  assert(blankLabel.mealLabel === null, 'a whitespace-only label normalises to null (the implied-dinner default)');

  // --- get_meal_plan ---
  const range = await call('get_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  assert(range.length === 2, 'get_meal_plan returns both Christmas entries for that date');
  assert(range.some((e) => e.mealLabel === 'Breakfast') && range.some((e) => e.mealLabel === 'Lunch'), 'both labels are present');
  const breakfastEntry = range.find((e) => e.mealLabel === 'Breakfast');
  assert(typeof breakfastEntry.planEntryId === 'string' && breakfastEntry.planEntryId !== '', 'get_meal_plan returns a plan_entry_id so rows can be addressed for removal');
  assert(range.every((e) => typeof e.planEntryId === 'string'), 'every planned entry carries its plan_entry_id');

  // The plan shows the recipe's score on each row; it is read from the recipe, never stored on the
  // plan, so rescoring a dish changes every future view of it — including a week already planned.
  await call('update_recipe', { recipe_id: pool.recipesMeals.find((r) => r.meal_name === 'Pancakes').recipe_id, rating: 2 });
  const ratedPlan = await call('get_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  const pancakesRow = ratedPlan.find((e) => e.mealName === 'Pancakes');
  assert(pancakesRow?.rating === 2, 'get_meal_plan carries the recipe’s rating onto the planned row');
  assert(pancakesRow?.isFavorite === true, 'and its star, since the plan is where you decide what to cook');
  const lunchEntry = range.find((e) => e.mealLabel === 'Lunch');
  assert(typeof lunchEntry.recipeId === 'string' && lunchEntry.recipeId !== '', 'get_meal_plan returns the recipe_id, which is how a planned meal addresses its recipe');
  assert(!('sourceUrl' in lunchEntry), 'get_meal_plan carries no sourceUrl — the plan links to the recipe, and the recipe owns the outbound link');
  const noArgsRange = await call('get_meal_plan', {});
  assert(Array.isArray(noArgsRange), 'get_meal_plan with no args uses its default date range without throwing');

  // The week view keys its days as plain Y-M-D headings. Postgres' DATE parsed by the driver is a
  // JS Date, which JSON writes as "2026-12-25T00:00:00.000Z" — a value that never equals a day
  // heading, so every day rendered empty while this tool reported success. Ask for text instead.
  const mealPlanQuery = pool.queries.map((q) => q.sql).find((s) => s.includes('rm.meal_name, rm.recipe_id'));
  assert(
    Boolean(mealPlanQuery) && /to_char\(mpe\.planned_date, 'YYYY-MM-DD'\)/.test(mealPlanQuery),
    'get_meal_plan reads planned_date as YYYY-MM-DD text, not the driver Date that JSON renders as a timestamp',
  );
  assert(
    /mpe\.target_servings::float8/.test(mealPlanQuery ?? ''),
    'get_meal_plan casts numeric target_servings to float8 so it arrives as a number, matching its declared type',
  );

  // --- generate_shopping_list_from_meal_plan: aggregates + dedupes across both Christmas meals ---
  const shoppingList = await call('generate_shopping_list_from_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  assert(shoppingList.mealsConsidered === 2, 'both Christmas meals were considered');
  assert(shoppingList.itemsAdded.length === new Set(shoppingList.itemsAdded.map((i) => i.toLowerCase())).size, 'no duplicate ingredient names within the added list');
  assert(shoppingList.itemsAdded.some((i) => i.toLowerCase() === 'flour'), 'flour (shared by both meals) was added exactly once, not twice');
  assert(pool.lists.some((l) => l.name === 'Shopping List' && l.is_shopping === true), 'the dedicated Shopping list was created');
  // Recipes no longer mirrors to Notion. It announces each inserted row through core's
  // list-item-events registry, and the Notion package subscribes — so what this suite owes is the
  // announcement, one per added item, attributed to the member who ran it.
  assert(
    announced.filter((c) => c.kind === 'upserted').length === shoppingList.itemsAdded.length,
    'every newly-added item was announced to list-item subscribers',
  );
  assert(
    announced.every((c) => c.ownerUserId === userId),
    'and attributed to the member whose list it landed on',
  );

  // --- every generated row names the meals that need it, so it can be removed knowingly ---
  const flourRow = pool.listItems.find((i) => i.item_name.toLowerCase().endsWith('flour'));
  assert(
    flourRow && Array.isArray(flourRow.needed_for) && flourRow.needed_for.length === 2,
    'a row shared by both Christmas meals names both of them in needed_for',
  );
  assert(
    flourRow.needed_for.includes('Pancakes') && flourRow.needed_for.includes('Chicken Parmigiana'),
    'and the names are the meals a person would recognise, not recipe ids',
  );

  // --- running it again over the same range generates nothing: the meals are already shopped for ---
  const secondRun = await call('generate_shopping_list_from_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  assert(secondRun.itemsAdded.length === 0, 'a second run over the same range adds nothing new');
  assert(
    secondRun.mealsAlreadyGenerated.length === 2 && secondRun.itemsAdded.length === 0,
    'the meals are reported as already generated rather than silently skipped',
  );
  assert(
    pool.mealPlanEntries.filter((e) => e.planned_date === '2026-12-25').every((e) => e.shopping_generated_at !== null),
    'each generated plan entry records that it has been shopped for',
  );

  // --- ticking an item off does NOT make the week look ungenerated (the old duplicate bug) ---
  for (const item of pool.listItems) item.status = 'done';
  const afterTicking = await call('generate_shopping_list_from_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  assert(
    afterTicking.itemsAdded.length === 0 && afterTicking.mealsAlreadyGenerated.length === 2,
    'ticking the shop off does not re-add the whole week on the next run',
  );

  // --- regenerate: true redoes them, which is the explicit "I changed the plan" escape hatch ---
  const regenerated = await call('generate_shopping_list_from_meal_plan', {
    start_date: '2026-12-25',
    end_date: '2026-12-25',
    regenerate: true,
  });
  assert(regenerated.mealsConsidered === 2, 'regenerate: true reconsiders meals that were already generated');

  // --- a newly planned meal is the only thing a later run adds ---
  await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-12-26' });
  const incremental = await call('generate_shopping_list_from_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-26' });
  assert(
    incremental.mealsAlreadyGenerated.length === 2 && incremental.mealsConsidered === 3,
    'running for an overlapping range reports the two shopped-for meals but only generates the new one',
  );

  const afterShopping = await call('get_recipe', { meal_name: 'pancakes' });
  assert(afterShopping.ingredientsParsed === true, 'get_recipe reports ingredientsParsed: true after shopping-list generation has parsed it');

  // --- remove_meal_plan_entry: deletes exactly the targeted row by id ---
  const removed = await call('remove_meal_plan_entry', { plan_entry_id: breakfastEntry.planEntryId });
  assert(removed.deleted === true && removed.plannedDate === '2026-12-25' && removed.mealLabel === 'Breakfast', 'remove_meal_plan_entry deletes the targeted entry and reports what was removed');
  assert(!pool.mealPlanEntries.some((e) => e.plan_entry_id === breakfastEntry.planEntryId), 'the removed entry is gone from meal_plan_entries');
  const afterDelete = await call('get_meal_plan', { start_date: '2026-12-25', end_date: '2026-12-25' });
  assert(afterDelete.length === 1 && afterDelete[0].mealLabel === 'Lunch', 'only the removed entry disappears from get_meal_plan');

  // --- remove_meal_plan_entry: unknown id is a soft no-op, and args validation rejects empty ids ---
  const missingRemoval = await call('remove_meal_plan_entry', { plan_entry_id: 'no-such-entry' });
  assert(missingRemoval.deleted === false, 'remove_meal_plan_entry on a nonexistent id returns deleted: false rather than throwing');
  try {
    await call('remove_meal_plan_entry', { plan_entry_id: '' });
    assert(false, 'remove_meal_plan_entry rejects an empty plan_entry_id');
  } catch {
    assert(true, 'remove_meal_plan_entry rejects an empty plan_entry_id');
  }
}

// --- a recipe with no numeric yield contributes nothing, and says so ------------------------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(
    () => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }),
    (messages) => ({
      lines: (messages[1].content.split('Ingredients:\n')[1] ?? '')
        .split('\n')
        .filter(Boolean)
        .map((line) => ({ amount: null, unit: null, item: line.replace(/^\d+\.\s*/, ''), modifier: null, scalable: false })),
      baseServings: null,
    }),
  );
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  pool.recipesMeals.push({
    recipe_id: 'r-bitters',
    user_id: userId,
    meal_name: 'Bottle Bitters',
    ingredients: ['240 ml rum'],
    instructions: [],
    tags: [],
    prep_time: null,
    cook_time: null,
    servings: '1 x ~250 ml bottle',
    base_servings: null,
    source_url: null,
    is_favorite: false,
    ingredient_structure_version: null,
  });
  await call('add_meal_plan_entry', { meal_name: 'Bottle Bitters', planned_date: '2026-10-01' });
  const result = await call('generate_shopping_list_from_meal_plan', { start_date: '2026-10-01', end_date: '2026-10-01' });
  assert(
    result.mealsWithoutServings.length === 1 && result.mealsWithoutServings[0] === 'Bottle Bitters',
    'a meal that parsed but has no serving count is reported separately, not as an error',
  );
  assert(result.mealsWithErrors.length === 0, 'and it is not reported as a structuring failure');
  assert(result.itemsAdded.length === 0, 'it contributes no rows, because there is nothing to scale against');
  assert(
    pool.mealPlanEntries.every((e) => e.shopping_generated_at !== null),
    'and it is marked generated, so the structuring call is not paid again every run',
  );
}

// --- removing a planned meal takes its shopping rows with it, and only those ---------------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  const seed = (recipeId, mealName, ingredients) =>
    pool.recipesMeals.push({
      recipe_id: recipeId,
      user_id: userId,
      meal_name: mealName,
      ingredients,
      instructions: [],
      tags: [],
      prep_time: null,
      cook_time: null,
      servings: null,
      base_servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });
  seed('r-kale', 'Kale Salad', ['1 bunch kale', '2 lemons']);
  seed('r-stir', 'Stir Fry', ['1 bunch kale', '1 onion']);
  pool.mealPlanEntries.push(
    { plan_entry_id: 'p-kale', user_id: userId, recipe_id: 'r-kale', planned_date: '2026-09-01', meal_label: null, target_servings: null, shopping_generated_at: null },
    { plan_entry_id: 'p-stir', user_id: userId, recipe_id: 'r-stir', planned_date: '2026-09-02', meal_label: null, target_servings: null, shopping_generated_at: null },
  );

  await call('generate_shopping_list_from_meal_plan', { start_date: '2026-09-01', end_date: '2026-09-02' });
  const kaleRow = pool.listItems.find((i) => i.item_name.toLowerCase().includes('kale'));
  assert(
    kaleRow && kaleRow.needed_for.includes('Kale Salad') && kaleRow.needed_for.includes('Stir Fry'),
    'one generated kale row names both meals that need it',
  );

  const removedKale = await call('remove_meal_plan_entry', { plan_entry_id: 'p-kale' });
  assert(removedKale.deleted === true && removedKale.mealName === 'Kale Salad', 'the entry reports which meal was removed');
  assert(removedKale.wasGenerated === true, 'and that its shopping rows had been generated');

  const stillKale = pool.listItems.find((i) => i.item_name.toLowerCase().includes('kale'));
  assert(stillKale !== undefined, 'a row another meal still needs stays on the list');
  assert(
    stillKale.needed_for.length === 1 && stillKale.needed_for[0] === 'Stir Fry',
    'and no longer names the meal that was removed',
  );
  assert(removedKale.keptShoppingItems.some((n) => n.toLowerCase().includes('kale')), 'the removal reports the row it kept');

  const lemons = pool.listItems.find((i) => i.item_name.toLowerCase().includes('lemon'));
  assert(lemons === undefined, 'a row only the removed meal needed is gone');
  assert(
    removedKale.removedShoppingItems.some((n) => n.toLowerCase().includes('lemon')),
    'and the removal reports what it took away',
  );
  assert(
    pool.listItems.some((i) => i.item_name.toLowerCase().includes('onion')),
    'the other meal’s own rows are untouched',
  );
}

// --- move: the entry keeps its id, and taking an occupied slot displaces its occupant ----------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  const seed = (recipeId, mealName, ingredients) =>
    pool.recipesMeals.push({
      recipe_id: recipeId,
      user_id: userId,
      meal_name: mealName,
      ingredients,
      instructions: [],
      tags: [],
      prep_time: null,
      cook_time: null,
      servings: null,
      base_servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });
  seed('r-soup', 'Soup', ['1 onion']);
  seed('r-pie', 'Pie', ['1 apple']);

  const soup = await call('add_meal_plan_entry', { meal_name: 'Soup', planned_date: '2026-09-07' });
  await call('add_meal_plan_entry', { meal_name: 'Pie', planned_date: '2026-09-09' });
  await call('generate_shopping_list_from_meal_plan', { start_date: '2026-09-06', end_date: '2026-09-12' });
  assert(pool.mealPlanEntries.every((e) => e.shopping_generated_at !== null), 'both meals are shopped for before the move');

  const soupEntry = pool.mealPlanEntries.find((e) => e.recipe_id === 'r-soup');
  const moved = await call('move_meal_plan_entry', { plan_entry_id: soupEntry.plan_entry_id, planned_date: '2026-09-10' });
  assert(moved.moved === true && moved.plannedDate === '2026-09-10', 'the meal lands on its new date');
  assert(
    moved.planEntryId === soupEntry.plan_entry_id && pool.mealPlanEntries.some((e) => e.plan_entry_id === soupEntry.plan_entry_id),
    'the entry keeps its id — a move is not a delete and an insert',
  );
  assert(moved.from.plannedDate === '2026-09-07', 'and reports where it came from');
  assert(!moved.replaced, 'moving onto an empty slot replaces nothing');
  assert(
    pool.mealPlanEntries.find((e) => e.plan_entry_id === soupEntry.plan_entry_id).shopping_generated_at !== null,
    'a meal that was already shopped for stays shopped for after moving — its ingredients did not change',
  );

  // Soup (1 onion) and Pie (1 apple) were both on the list; moving did not disturb either.
  assert(pool.listItems.length === 2, 'moving a meal does not touch the shopping list');

  // Now move Soup onto Pie's slot: Pie is displaced, so its shopping goes with it.
  const ontoPie = await call('move_meal_plan_entry', { plan_entry_id: soupEntry.plan_entry_id, planned_date: '2026-09-09' });
  assert(ontoPie.replaced === true && ontoPie.replacedMeal.mealName === 'Pie', 'moving onto an occupied slot replaces that meal');
  assert(!pool.mealPlanEntries.some((e) => e.recipe_id === 'r-pie'), 'the displaced meal is gone from the plan');
  assert(
    !pool.listItems.some((i) => i.item_name.toLowerCase().includes('apple')),
    'and its shopping row is gone with it',
  );
  assert(
    pool.listItems.some((i) => i.item_name.toLowerCase().includes('onion')),
    'while the mover’s own shopping row stays',
  );

  // A move that changes nothing reports success and replaces nothing.
  const noop = await call('move_meal_plan_entry', { plan_entry_id: soupEntry.plan_entry_id, planned_date: '2026-09-09' });
  assert(noop.moved === true && noop.from === undefined && noop.replaced === false, 'moving onto its own slot is a no-op, not an error');

  // Label-only moves work, and clearing the label returns the entry to the implied-dinner slot.
  const relabel = await call('move_meal_plan_entry', { plan_entry_id: soupEntry.plan_entry_id, meal_label: 'Lunch' });
  assert(relabel.mealLabel === 'Lunch' && relabel.plannedDate === '2026-09-09', 'a label-only move keeps the date');
  const cleared = await call('move_meal_plan_entry', { plan_entry_id: soupEntry.plan_entry_id, meal_label: null });
  assert(cleared.mealLabel === null, 'an explicit null label clears it back to the default slot');

  // Args validation: a move must actually move somewhere, and an unknown id is soft.
  for (const bad of [{}, { plan_entry_id: '' }, { plan_entry_id: soupEntry.plan_entry_id }]) {
    try {
      await call('move_meal_plan_entry', bad);
      assert(false, `move_meal_plan_entry rejects ${JSON.stringify(bad)}`);
    } catch {
      assert(true, `move_meal_plan_entry rejects ${JSON.stringify(bad)}`);
    }
  }
  const missing = await call('move_meal_plan_entry', { plan_entry_id: 'no-such-entry', planned_date: '2026-09-11' });
  assert(missing.moved === false, 'moving a nonexistent entry returns moved: false rather than throwing');
}

// --- clear a day: every meal on it, and the shopping those meals produced ----------------------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  const seed = (recipeId, mealName, ingredients) =>
    pool.recipesMeals.push({
      recipe_id: recipeId,
      user_id: userId,
      meal_name: mealName,
      ingredients,
      instructions: [],
      tags: [],
      prep_time: null,
      cook_time: null,
      servings: null,
      base_servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });
  seed('r-a', 'Sunday Roast', ['1 chicken', '1 bunch kale']);
  seed('r-b', 'Monday Pasta', ['1 bunch kale', '1 packet pasta']);

  // A two-slot day (Christmas): breakfast and lunch, no dinner.
  await call('add_meal_plan_entry', { meal_name: 'Sunday Roast', planned_date: '2026-10-04' });
  await call('add_meal_plan_entry', { meal_name: 'Sunday Roast', planned_date: '2026-10-05', meal_label: 'Breakfast' });
  await call('add_meal_plan_entry', { meal_name: 'Monday Pasta', planned_date: '2026-10-05', meal_label: 'Lunch' });
  await call('generate_shopping_list_from_meal_plan', { start_date: '2026-10-04', end_date: '2026-10-10' });

  const kale = pool.listItems.find((i) => i.item_name.toLowerCase().includes('kale'));
  assert(kale && kale.needed_for.length === 2, 'kale is needed by both days’ meals');

  const cleared = await call('clear_meal_plan_day', { planned_date: '2026-10-05' });
  assert(cleared.cleared === 2, 'both slots on that date are cleared, not just the dinner slot');
  assert(cleared.meals.length === 2, 'and both are reported by name');
  assert(
    !pool.mealPlanEntries.some((e) => e.planned_date === '2026-10-05'),
    'nothing is left planned on the cleared date',
  );

  const remainingKale = pool.listItems.find((i) => i.item_name.toLowerCase().includes('kale'));
  assert(remainingKale !== undefined && remainingKale.needed_for.length === 1, 'kale stays, because Sunday still needs it');
  assert(remainingKale.needed_for[0] === 'Sunday Roast', 'and now names only Sunday');
  assert(
    !pool.listItems.some((i) => i.item_name.toLowerCase().includes('pasta')),
    'the pasta only Monday needed is gone',
  );
  assert(
    cleared.removedShoppingItems.some((n) => n.toLowerCase().includes('pasta')) &&
      cleared.keptShoppingItems.some((n) => n.toLowerCase().includes('kale')),
    'the report separates what it removed from what another meal still needs',
  );
  assert(
    pool.mealPlanEntries.some((e) => e.planned_date === '2026-10-04'),
    'the other day is untouched',
  );

  const empty = await call('clear_meal_plan_day', { planned_date: '2026-10-06' });
  assert(empty.cleared === 0, 'clearing an empty day is a no-op, not an error');
}

// --- two helpings of one recipe stay distinguishable when one date is cleared ------------------
// The case `needed_for` (labels only) could not express: pancakes on Tuesday and again on Saturday.
// Clearing Saturday must not strip Pancakes off the row Tuesday still needs.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  pool.recipesMeals.push({
    recipe_id: 'r-pancakes',
    user_id: userId,
    meal_name: 'Pancakes',
    ingredients: ['2 eggs'],
    instructions: [],
    tags: [],
    prep_time: null,
    cook_time: null,
    servings: null,
    base_servings: null,
    source_url: null,
    is_favorite: false,
    ingredient_structure_version: null,
  });
  await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-11-03' });
  await call('add_meal_plan_entry', { meal_name: 'Pancakes', planned_date: '2026-11-07' });
  await call('generate_shopping_list_from_meal_plan', { start_date: '2026-11-02', end_date: '2026-11-08' });

  const eggs = pool.listItems.find((i) => i.item_name.toLowerCase().includes('egg'));
  assert(eggs && eggs.needed_for.length === 1, 'the row names the meal once, though two dates need it');
  assert(eggs.needed_for_entry_ids.length === 2, 'and carries both plan entries behind that one name');

  const saturday = pool.mealPlanEntries.find((e) => e.planned_date === '2026-11-07');
  await call('clear_meal_plan_day', { planned_date: '2026-11-07' });

  const stillEggs = pool.listItems.find((i) => i.item_name.toLowerCase().includes('egg'));
  assert(stillEggs !== undefined, 'clearing one of two same-recipe dates leaves the other’s row');
  assert(
    stillEggs.needed_for_entry_ids.length === 1 && stillEggs.needed_for_entry_ids[0] !== saturday.plan_entry_id,
    'and drops only the cleared entry, not the one Tuesday still needs',
  );
  assert(stillEggs.needed_for.length === 1 && stillEggs.needed_for[0] === 'Pancakes', 'the label is still right');
}

// --- replacing a slot with add_meal_plan_entry clears the replaced meal's shopping -------------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const call = (name, args) => withUser((ctx) => registry.get(name).handler(args, ctx));

  const seed = (recipeId, mealName, ingredients) =>
    pool.recipesMeals.push({
      recipe_id: recipeId,
      user_id: userId,
      meal_name: mealName,
      ingredients,
      instructions: [],
      tags: [],
      prep_time: null,
      cook_time: null,
      servings: null,
      base_servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });
  seed('r-fish', 'Fish Pie', ['1 fish']);
  seed('r-curry', 'Curry', ['1 onion']);

  await call('add_meal_plan_entry', { meal_name: 'Fish Pie', planned_date: '2026-11-10' });
  await call('generate_shopping_list_from_meal_plan', { start_date: '2026-11-09', end_date: '2026-11-15' });
  assert(pool.listItems.some((i) => i.item_name.toLowerCase().includes('fish')), 'the fish is on the list');

  const replaced = await call('add_meal_plan_entry', { meal_name: 'Curry', planned_date: '2026-11-10' });
  assert(
    replaced.replaced === true && replaced.replacedMealName === 'Fish Pie',
    'replanning the slot reports which meal it replaced',
  );
  assert(
    !pool.listItems.some((i) => i.item_name.toLowerCase().includes('fish')),
    'and the replaced meal’s shopping goes with it, rather than being left for a dinner nobody is cooking',
  );
}

// --- generate_shopping_list_from_meal_plan: every inserted row is announced once ----------------
// Generation writes core's list_items directly. It does not know or care whether a mirror exists:
// it announces, and whoever subscribed (plugins/notion) does the rest. Before this, the same fact
// was asserted against a fake Notion client living in this file — the duplication the registry
// exists to remove.
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const announced = [];
  const unsubscribe = subscribeToListItems((change) => announced.push(change));
  const llm = createFakeLlm(() => ({ mealName: 'unused', ingredients: ['x'], instructions: [], tags: [] }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  pool.recipesMeals.push({
    recipe_id: 'seed-only',
    user_id: userId,
    meal_name: 'Only Dish',
    ingredients: ['salt'],
    instructions: [],
    tags: [],
    prep_time: null,
    cook_time: null,
    servings: null,
    base_servings: null,
    source_url: null,
    is_favorite: false,
    ingredient_structure_version: null,
  });
  await db.withUserScope(userId, (session) =>
    registry.get('add_meal_plan_entry').handler({ meal_name: 'Only Dish', planned_date: '2026-08-01' }, { userId, db: session }),
  );
  const result = await db.withUserScope(userId, (session) =>
    registry.get('generate_shopping_list_from_meal_plan').handler({ start_date: '2026-08-01', end_date: '2026-08-01' }, { userId, db: session }),
  );
  assert(result.itemsAdded.length === 1, 'shopping list generation inserts into core list_items');
  assert(
    announced.length === 1 && announced[0].kind === 'upserted',
    'and announces exactly that one insert, with no mirror configured anywhere',
  );
  assert(announced[0].ownerUserId === userId, 'attributed to the caller, whose list it landed on');
  unsubscribe();
}

// --- generate_shopping_list_from_meal_plan: classifies each new item into its target list's
// section_order, same as plugins/lists' add_list_item does for manually-added items ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const sectionLlm = createFakeLlm((messages) => {
    const itemName = messages[1].content.toLowerCase();
    return { section: itemName.includes('flour') ? 'baking' : itemName.includes('onion') ? 'veggies' : 'other' };
  });
  const tools = await registerTools({ llm: sectionLlm, embeddings: null, cipher: null, settings: createFakeSettings(),  });
  const registry = createToolRegistry(tools);

  pool.recipesMeals.push({
    recipe_id: 'seed-sectioned',
    user_id: userId,
    meal_name: 'Sectioned Dish',
    ingredients: ['flour', 'onion'],
    instructions: [],
    tags: [],
    prep_time: null,
    cook_time: null,
    servings: null,
    base_servings: null,
    source_url: null,
    is_favorite: false,
    ingredient_structure_version: null,
  });
  // Pre-define the target list's section order, same as plugins/lists' set_list_section_order —
  // duplicated here since this fake pool doesn't share state with that plugin's own tests.
  pool.lists.push({ list_id: 'sectioned-list', user_id: userId, name: 'Grocery List', section_order: ['veggies', 'baking'] });

  await db.withUserScope(userId, (session) =>
    registry.get('add_meal_plan_entry').handler({ meal_name: 'Sectioned Dish', planned_date: '2026-08-02' }, { userId, db: session }),
  );
  const result = await db.withUserScope(userId, (session) =>
    registry
      .get('generate_shopping_list_from_meal_plan')
      .handler({ start_date: '2026-08-02', end_date: '2026-08-02' }, { userId, db: session }),
  );

  assert(result.itemsAdded.length === 2, 'both ingredients were added to the pre-existing sectioned list');
  const classifyCalls = sectionLlm.calls.filter((c) => c.options.forceTool === 'classify_section');
  assert(classifyCalls.length === 2, 'each new ingredient triggered exactly one section classification call');
  assert(pool.listItems.find((i) => i.item_name === 'Flour').section === 'baking', 'flour was classified into the baking section');
  assert(pool.listItems.find((i) => i.item_name === 'Onion').section === 'veggies', 'onion was classified into the veggies section');
}

// --- delete_recipe: blocks when still planned or logged, succeeds otherwise, is user-scoped ---
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const tools = await registerTools({ llm: createFakeLlm(() => ({})), embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const withUser = (fn) => db.withUserScope(userId, (session) => fn({ userId, db: session }));
  const seedRecipe = (recipeId, mealName) =>
    pool.recipesMeals.push({
      recipe_id: recipeId,
      user_id: userId,
      meal_name: mealName,
      ingredients: [],
      instructions: [],
      tags: [],
      prep_time: null,
      cook_time: null,
      servings: null,
      source_url: null,
      is_favorite: false,
      rating: null,
      ingredient_structure_version: null,
    });

  seedRecipe('planned-recipe', 'Planned Dish');
  pool.mealPlanEntries.push({ plan_entry_id: 'plan-x', user_id: userId, recipe_id: 'planned-recipe', planned_date: '2026-08-05', meal_label: null });

  let plannedError;
  try {
    await withUser((ctx) => registry.get('delete_recipe').handler({ recipe_id: 'planned-recipe' }, ctx));
  } catch (err) {
    plannedError = err;
  }
  assert(plannedError instanceof Error && /meal plan/i.test(plannedError.message), 'delete_recipe throws a descriptive error when the recipe is still planned');
  assert(pool.recipesMeals.some((r) => r.recipe_id === 'planned-recipe'), 'the recipe still exists after a blocked delete');

  seedRecipe('logged-recipe', 'Logged Dish');
  pool.shoppingLogs.push({ log_id: 'log-1', user_id: userId, recipe_id: 'logged-recipe', item_name: 'broth', is_staple: false });

  let loggedError;
  try {
    await withUser((ctx) => registry.get('delete_recipe').handler({ recipe_id: 'logged-recipe' }, ctx));
  } catch (err) {
    loggedError = err;
  }
  assert(loggedError instanceof Error && /shopping log/i.test(loggedError.message), 'delete_recipe throws a descriptive error when the recipe is still referenced by a shopping log entry');
  assert(pool.recipesMeals.some((r) => r.recipe_id === 'logged-recipe'), 'the recipe still exists after being blocked by a shopping log reference');

  seedRecipe('free-recipe', 'Free Dish');
  const deleted = await withUser((ctx) => registry.get('delete_recipe').handler({ recipe_id: 'free-recipe' }, ctx));
  assert(deleted.deleted === true && deleted.mealName === 'Free Dish', 'delete_recipe succeeds for a recipe with no meal-plan or shopping-log references');
  assert(!pool.recipesMeals.some((r) => r.recipe_id === 'free-recipe'), 'the deleted recipe is gone from recipes_meals');

  const missing = await withUser((ctx) => registry.get('delete_recipe').handler({ recipe_id: 'no-such-recipe' }, ctx));
  assert(missing.deleted === false, 'delete_recipe on a nonexistent id returns deleted: false rather than throwing');

  seedRecipe('someone-elses-recipe', 'Someone Elses Dish');
  const otherUserId = '99999999-9999-9999-9999-999999999999';
  const wrongUserResult = await db.withUserScope(otherUserId, (session) =>
    registry.get('delete_recipe').handler({ recipe_id: 'someone-elses-recipe' }, { userId: otherUserId, db: session }),
  );
  assert(wrongUserResult.deleted === false, 'delete_recipe is user-scoped: another user cannot delete this recipe');
  assert(pool.recipesMeals.some((r) => r.recipe_id === 'someone-elses-recipe'), 'the recipe survives a wrong-user delete attempt');

  // --- remove_meal_plan_entry: user-scoped, same boundary as delete_recipe ---
  const wrongUserRemoval = await db.withUserScope(otherUserId, (session) =>
    registry.get('remove_meal_plan_entry').handler({ plan_entry_id: 'plan-x' }, { userId: otherUserId, db: session }),
  );
  assert(wrongUserRemoval.deleted === false, "remove_meal_plan_entry is user-scoped: another user cannot remove this entry");
  assert(pool.mealPlanEntries.some((e) => e.plan_entry_id === 'plan-x'), 'the entry survives a wrong-user removal attempt');

  const ownRemoval = await withUser((ctx) => registry.get('remove_meal_plan_entry').handler({ plan_entry_id: 'plan-x' }, ctx));
  assert(ownRemoval.deleted === true && ownRemoval.mealLabel === null, 'remove_meal_plan_entry deletes the owner\'s own entry (and reports its null label)');
  assert(!pool.mealPlanEntries.some((e) => e.plan_entry_id === 'plan-x'), 'the owner-removed entry is gone from meal_plan_entries');
}

if (process.exitCode) {
  console.error('\nrecipes verification FAILED');
  process.exit(1);
}
console.log('\nrecipes verification passed');
