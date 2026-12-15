/**
 * @file plugins/recipes/scripts/verify-recipe-versions.mjs
 * @stamp 2026-12-01
 * @architectural-role Pure Function — checks the version model's rules and the mobile diff
 * @description
 * Two halves, both runnable in plain Node.
 *
 * **The model.** `recipeVersion.ts` and the tools that write versions are pure or fakeable, so this
 * drives the real handlers through a fake Postgres the way verify-recipes.mjs does, and asserts the
 * things a person would notice when they broke:
 *
 *   - an edit mints a version; a favourite or a rating does not
 *   - a snapshot holds ingredient LINES, not the structured form, so a restore goes back through
 *     update_recipe's own text-only contract instead of failing its validation
 *   - branch does not move current; promote does, and rewrites the recipe row with it
 *   - versions are numbered by creation and never reuse a number
 *   - a fork makes a new recipe, a branch makes a new version of the same one
 *   - a batch attaches to a version, and counts as "made" separately from the plan's "planned"
 *
 * **The diff.** `recipeVersionDiff.ts` is pure, so its output is asserted directly: a rewritten line
 * is one `changed` row (not a remove plus an add), a genuinely new line is `added`, ingredients keep
 * their unchanged context, and steps show only what moved. That shape is what the phone renders
 * without gutters, so getting it wrong is a UI bug the type checker cannot see.
 *
 * Run: node plugins/recipes/scripts/verify-recipe-versions.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { registerTools } from '../dist/index.js';
import {
  editedFields,
  needsVersion,
  nextVersionNo,
  snapshotOf,
  versionLabel,
} from '../dist/recipeVersion.js';
import { countChanges, diffSnapshots, firstLine } from '../ui/recipeVersionDiff.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path) => readFileSync(`${repo}${path}`, 'utf8');

const userId = '11111111-1111-1111-1111-111111111111';

// --- fake LLM + settings ---------------------------------------------------------------------
function createFakeLlm(responder) {
  return {
    calls: [],
    async callTool(options) {
      this.calls.push(options);
      return responder(options);
    },
    async complete() {
      throw new Error('not used');
    },
  };
}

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

// --- fake pool -------------------------------------------------------------------------------
// Only the statements the version tools issue. Anything else throws, so a query the real tools add
// tomorrow fails loudly here rather than passing silently.
function createFakePool() {
  const recipesMeals = [];
  const versions = [];
  const batches = [];
  const mealPlanEntries = [];
  let recipeCounter = 0;
  let versionCounter = 0;
  let batchCounter = 0;

  function nextVersionNo(recipeId) {
    const used = versions.filter((v) => v.recipe_id === recipeId).map((v) => v.version_no);
    return used.length === 0 ? 1 : Math.max(...used) + 1;
  }

  const pool = {
    recipesMeals,
    versions,
    batches,
    mealPlanEntries,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) return { rows: [] };

          // create_recipe / import_recipe / fork_recipe inserts.
          if (sql.startsWith('insert into recipes_meals')) {
            const recipe_id = `recipe-${++recipeCounter}`;
            const hasFork = sql.includes('forked_from_recipe_id');
            const [u, mealName, ingredients, instructions, tags, prepTime, cookTime, servings, sourceUrl, forkId, forkName] = params;
            recipesMeals.push({
              recipe_id,
              user_id: u,
              meal_name: mealName,
              ingredients: JSON.parse(ingredients),
              instructions: JSON.parse(instructions),
              tags,
              prep_time: prepTime,
              cook_time: cookTime,
              servings,
              source_url: sourceUrl ?? null,
              base_servings: null,
              is_favorite: false,
              rating: null,
              current_version_id: null,
              forked_from_recipe_id: hasFork ? forkId : null,
              forked_from_name: hasFork ? forkName : null,
              ingredient_structure_version: null,
            });
            return { rows: [{ recipe_id }] };
          }

          // createVersion: the number is computed in the same statement.
          if (sql.startsWith('insert into recipe_versions')) {
            const [recipeId, name, note, snapshot, parentVersionId, authorId] = params;
            const version_id = `version-${++versionCounter}`;
            const version_no = nextVersionNo(recipeId);
            versions.push({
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

          // promote: the row becomes the snapshot and the pointer moves, in one statement.
          if (sql.includes('set current_version_id = $1') && sql.includes('ingredients = $2')) {
            const [versionId, ingredients, instructions, tags, prepTime, cookTime, servings, recipeId, u] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            if (recipe) {
              recipe.current_version_id = versionId;
              recipe.ingredients = JSON.parse(ingredients);
              recipe.instructions = JSON.parse(instructions);
              recipe.tags = tags;
              recipe.prep_time = prepTime;
              recipe.cook_time = cookTime;
              recipe.servings = servings;
              recipe.base_servings = null;
            }
            return { rows: [] };
          }

          // update_recipe reads the current version BEFORE the write, so the version it mints can
          // point at what it replaced.
          if (sql.startsWith('select current_version_id from recipes_meals where recipe_id')) {
            const [recipeId, u] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            return { rows: recipe ? [{ current_version_id: recipe.current_version_id }] : [] };
          }

          if (sql.startsWith('update recipes_meals set')) {
            const [recipeId, u, ...rest] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            if (!recipe) return { rows: [] };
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
                  rating: recipe.rating,
                },
              ],
            };
          }

          // get_recipe_versions — distinguished from the single-version read by NOT selecting the
          // snapshot. Both start with the same column prefix, so the trailing columns decide.
          if (sql.includes('select v.version_id, v.version_no, v.name, v.note,') && !sql.includes('v.snapshot')) {
            const [recipeId, u] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            if (!recipe) return { rows: [] };
            return {
              rows: versions
                .filter((v) => v.recipe_id === recipeId)
                .sort((a, b) => b.version_no - a.version_no)
                .map((v) => {
                  const parent = versions.find((p) => p.version_id === v.parent_version_id);
                  const own = batches.filter((b) => b.version_id === v.version_id);
                  return {
                    version_id: v.version_id,
                    version_no: v.version_no,
                    name: v.name,
                    note: v.note,
                    author_name: 'Alice',
                    created_on: '2026-12-01',
                    is_current: recipe.current_version_id === v.version_id,
                    parent_version_id: v.parent_version_id,
                    parent_version_no: parent ? parent.version_no : null,
                    batch_count: own.length,
                    last_made_on: own.length > 0 ? own.map((b) => b.made_on).sort().slice(-1)[0] : null,
                  };
                }),
            };
          }

          // get_recipe_versions' plan count
          if (sql.includes('count(*)::int as count from meal_plan_entries')) {
            const [recipeId, u] = params;
            return { rows: [{ count: mealPlanEntries.filter((e) => e.recipe_id === recipeId && e.user_id === u).length }] };
          }

          // get_recipe_version: the version asked for, with its snapshot and author.
          if (sql.includes('v.snapshot') && sql.includes('author.name as author_name')) {
            const [versionId, u] = params;
            const v = versions.find((x) => x.version_id === versionId);
            const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === u) : null;
            if (!v || !recipe) return { rows: [] };
            return {
              rows: [
                {
                  version_id: v.version_id,
                  version_no: v.version_no,
                  name: v.name,
                  note: v.note,
                  snapshot: v.snapshot,
                  created_on: '2026-12-01',
                  parent_version_id: v.parent_version_id,
                  recipe_id: v.recipe_id,
                  meal_name: recipe.meal_name,
                  is_current: recipe.current_version_id === v.version_id,
                  author_name: 'Alice',
                  batch_count: batches.filter((b) => b.version_id === v.version_id).length,
                },
              ],
            };
          }
          if (sql.includes('from recipe_versions where version_id = $1')) {
            const [versionId] = params;
            const v = versions.find((x) => x.version_id === versionId);
            return {
              rows: v
                ? [{ version_id: v.version_id, version_no: v.version_no, name: v.name, note: v.note, snapshot: v.snapshot, created_on: '2026-12-01', parent_version_id: v.parent_version_id }]
                : [],
            };
          }

          // branch_recipe_version / promote: the source lookup (recipe row + snapshot).
          if (sql.includes('join recipes_meals rm on rm.recipe_id = v.recipe_id') && sql.includes('v.snapshot')) {
            const [versionId, u] = params;
            const v = versions.find((x) => x.version_id === versionId);
            const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === u) : null;
            if (!v || !recipe) return { rows: [] };
            return {
              rows: [
                {
                  recipe_id: recipe.recipe_id,
                  meal_name: recipe.meal_name,
                  version_no: v.version_no,
                  name: v.name,
                  snapshot: v.snapshot,
                  already_current: recipe.current_version_id === v.version_id,
                },
              ],
            };
          }

          // get_recipe_version's "what is current" probe, so the banner can name it. Checked before
          // the other current_version_id joins because it also selects only the number and name.
          if (sql.includes('select cv.version_no, cv.name')) {
            const [recipeId] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId);
            const v = recipe?.current_version_id ? versions.find((x) => x.version_id === recipe.current_version_id) : null;
            return { rows: v ? [{ version_no: v.version_no, name: v.name }] : [] };
          }

          // promote: what was current, for the "was v2" sentence. Checked BEFORE the fork probe — both
          // join through current_version_id, and this one selects only the number and name.
          if (sql.includes('select v.version_no, v.name') && sql.includes('from recipes_meals rm')) {
            const [recipeId] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId);
            const v = recipe?.current_version_id ? versions.find((x) => x.version_id === recipe.current_version_id) : null;
            return { rows: v ? [{ version_no: v.version_no, name: v.name }] : [] };
          }

          // fork_recipe: current snapshot via the recipe's version.
          if (sql.includes('join recipe_versions v on v.version_id = rm.current_version_id')) {
            const [recipeId, u] = params;
            const recipe = recipesMeals.find((r) => r.recipe_id === recipeId && r.user_id === u);
            if (!recipe || !recipe.current_version_id) return { rows: [] };
            const v = versions.find((x) => x.version_id === recipe.current_version_id);
            return { rows: [{ recipe_id: recipe.recipe_id, meal_name: recipe.meal_name, snapshot: v.snapshot }] };
          }

          // update_recipe_version: note and name only, never the snapshot.
          if (sql.startsWith('update recipe_versions v')) {
            const [versionId, u, ...rest] = params;
            const v = versions.find((x) => x.version_id === versionId);
            const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === u) : null;
            if (!v || !recipe) return { rows: [] };
            let i = 0;
            if (sql.includes('note = $')) v.note = rest[i++];
            if (sql.includes('name = $')) v.name = rest[i++];
            return { rows: [{ version_id: v.version_id, version_no: v.version_no, name: v.name, note: v.note }] };
          }

          // batches
          if (sql.startsWith('insert into recipe_batches')) {
            const [versionId, madeOn, note, planEntryId, createdBy] = params;
            const v = versions.find((x) => x.version_id === versionId);
            const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === createdBy) : null;
            if (!recipe) return { rows: [] };
            const batch_id = `batch-${++batchCounter}`;
            batches.push({ batch_id, version_id: versionId, made_on: madeOn ?? '2026-12-01', note: note ?? null, plan_entry_id: planEntryId ?? null, created_by: createdBy });
            return { rows: [{ batch_id, made_on: madeOn ?? '2026-12-01' }] };
          }
          if (sql.includes('from recipe_batches b') && sql.includes('select b.batch_id')) {
            const [versionId, u] = params;
            const v = versions.find((x) => x.version_id === versionId);
            const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === u) : null;
            if (!recipe) return { rows: [] };
            return {
              rows: batches
                .filter((b) => b.version_id === versionId)
                .map((b) => ({ batch_id: b.batch_id, made_on: b.made_on, note: b.note, author_name: 'Alice', created_on: '2026-12-01' })),
            };
          }
          if (sql.startsWith('delete from recipe_batches')) {
            const [batchId, u] = params;
            const idx = batches.findIndex((b) => {
              if (b.batch_id !== batchId) return false;
              const v = versions.find((x) => x.version_id === b.version_id);
              const recipe = v ? recipesMeals.find((r) => r.recipe_id === v.recipe_id && r.user_id === u) : null;
              return Boolean(recipe);
            });
            if (idx === -1) return { rows: [] };
            batches.splice(idx, 1);
            return { rows: [{ batch_id: batchId }] };
          }

          // delete_recipe's reference checks, and the delete itself. A recipe with no plan entries and
          // no shopping logs is the ordinary case a fork falls into.
          if (sql.startsWith('select planned_date from meal_plan_entries')) return { rows: [] };
          if (sql.startsWith('select count(*)::text as count from shopping_logs')) return { rows: [{ count: '0' }] };
          if (sql.startsWith('delete from recipes_meals')) {
            const [recipeId, u] = params;
            const idx = recipesMeals.findIndex((r) => r.recipe_id === recipeId && r.user_id === u);
            if (idx === -1) return { rows: [] };
            const [removed] = recipesMeals.splice(idx, 1);
            // The DB cascades both tables; the fake does the same so the assertion afterwards means
            // what it says.
            for (const list of [versions, batches]) {
              for (let i = list.length - 1; i >= 0; i -= 1) {
                if (list[i].recipe_id === recipeId || (list[i].version_id && versions.find((v) => v.version_id === list[i].version_id)?.recipe_id === recipeId)) {
                  list.splice(i, 1);
                }
              }
            }
            return { rows: [{ recipe_id: removed.recipe_id, meal_name: removed.meal_name }] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql.slice(0, 120)}`);
        },
        release() {},
      };
    },
  };
  return pool;
}

// --- 1. the pure rules -----------------------------------------------------------------------
{
  assert(!needsVersion({ isFavorite: true }), 'starring a recipe does not mint a version');
  assert(!needsVersion({ rating: 4 }), 'rating a recipe does not mint a version');
  assert(needsVersion({ ingredients: ['2 carrots'] }), 'changing an ingredient does mint a version');
  assert(needsVersion({ versionNote: 'trimmed the celery' }) === false, 'a note alone is not a content change');
  assert(
    editedFields({ ingredients: ['a'], rating: 3, isFavorite: true }).join() === 'ingredients',
    'the edited-field list names only content fields',
  );

  const snapshot = snapshotOf({
    ingredients: [
      { raw: '4 chicken thighs', amount: 4, unit: null, item: 'chicken thighs', modifier: null, scalable: true },
      'a handful of basil',
    ],
    instructions: ['Heat the oven.'],
    tags: ['Mains'],
    prep_time: '10 min',
    cook_time: null,
    servings: '4',
  });
  assert(
    snapshot.ingredients.join('|') === '4 chicken thighs|a handful of basil',
    'a snapshot holds ingredient LINES, structured rows reduced to their raw text',
  );
  assert(
    snapshot.ingredients.every((line) => typeof line === 'string'),
    'so a restore can go back through update_recipe, which refuses structured objects',
  );

  assert(versionLabel(2, 'Fennel') === 'v2 · Fennel', 'a named version reads "v2 · Fennel"');
  assert(versionLabel(2, null) === 'v2', 'an unnamed version is just its number');
  assert(nextVersionNo([1, 2, 3]) === 4, 'the next number follows the highest');
  assert(nextVersionNo([1, 5]) === 6, 'a gap never causes a number to be reused');
  assert(nextVersionNo([]) === 1, 'a recipe with no versions starts at 1');
}

// --- 2. the diff shape -----------------------------------------------------------------------
{
  const before = {
    ingredients: ['2 carrots', '1 onion', 'salt, to taste'],
    instructions: ['Heat the oven.', 'Sear the chicken.'],
    tags: ['Stew'],
    prepTime: '10 min',
    cookTime: '35 min',
    servings: '4',
  };
  const after = {
    ingredients: ['3 carrots', '1 onion', 'salt, to taste', '2 tbsp fennel seed'],
    instructions: ['Heat the oven.', 'Sear the chicken skin-side down, 8 minutes.'],
    tags: ['Stew'],
    prepTime: '10 min',
    cookTime: '40 min',
    servings: '4',
  };

  const diff = diffSnapshots(before, after);
  const changed = diff.ingredients.filter((r) => r.kind === 'changed');
  assert(
    changed.length === 1 && changed[0].before === '2 carrots' && changed[0].after === '3 carrots',
    'a rewritten ingredient is ONE changed row, not a remove plus an add',
  );
  assert(
    diff.ingredients.filter((r) => r.kind === 'same').length === 2,
    'unchanged ingredients stay in the list, so proportion is visible',
  );
  assert(
    diff.ingredients.some((r) => r.kind === 'added' && r.text === '2 tbsp fennel seed'),
    'a genuinely new ingredient is added, not paired with something it replaced',
  );
  assert(
    diff.steps.length === 1 && diff.steps[0].before === 'Sear the chicken.' && diff.steps[0].after?.startsWith('Sear the chicken skin-side'),
    'only the changed step appears, because a step is self-contained',
  );
  assert(
    diff.fields.some((f) => f.field === 'cookTime' && f.before === '35 min' && f.after === '40 min'),
    'a changed time is a field row, since it has no line to colour',
  );
  assert(!diff.fields.some((f) => f.field === 'tags'), 'an unchanged field is not listed');
  assert(
    countChanges(diff) === 4,
    'the count names things that differ: a changed ingredient, a new ingredient, a changed step, a changed time',
  );

  const none = diffSnapshots(before, before);
  assert(countChanges(none) === 0, 'an unchanged version has no changes');
  assert(firstLine('Two carrots.\nAnd celery.') === 'Two carrots.', 'a row shows the first line of the note');
  assert(firstLine(null) === '', 'and nothing when there is none');
}

// --- 3. the tools, end to end ----------------------------------------------------------------
{
  const pool = createFakePool();
  const db = createPostgresClient(pool);
  const llm = createFakeLlm(() => ({
    lines: [
      { amount: 2, unit: null, item: 'carrots', modifier: null, scalable: true },
      { amount: 1, unit: null, item: 'onion', modifier: null, scalable: true },
    ],
    baseServings: 4,
  }));
  const tools = await registerTools({ llm, embeddings: null, cipher: null, settings: createFakeSettings() });
  const registry = createToolRegistry(tools);
  const call = (name, args) => db.withUserScope(userId, (session) => registry.get(name).handler(args, { userId, db: session }));

  const created = await call('create_recipe', {
    mealName: 'Stew',
    ingredients: ['2 carrots', '1 onion'],
    instructions: ['Brown the meat.', 'Simmer.'],
    tags: ['Stew'],
    servings: '4',
  });
  assert(created.versionNo === 1, 'create_recipe mints version 1');
  assert(pool.versions.length === 1, 'exactly one version exists after a create');
  const first = pool.versions[0];
  assert(first.snapshot.ingredients.join('|') === '2 carrots|1 onion', 'the create snapshot holds the raw lines');

  // An opinion change mints nothing.
  await call('update_recipe', { recipe_id: created.recipeId, isFavorite: true });
  await call('update_recipe', { recipe_id: created.recipeId, rating: 5 });
  assert(pool.versions.length === 1, 'starring and rating do not add a version');

  // A content change mints one, with its note.
  const edited = await call('update_recipe', {
    recipe_id: created.recipeId,
    ingredients: ['3 carrots', '1 onion'],
    versionNote: 'Two carrots next time.',
  });
  assert(edited.versionNo === 2, 'a content edit mints version 2');
  assert(pool.versions[1].note === 'Two carrots next time.', 'and carries the note that explains it');
  assert(
    pool.recipesMeals[0].current_version_id === edited.versionId,
    'the edit made its version current',
  );

  // Version note/name with no content change is refused rather than silently dropped.
  let refused = false;
  try {
    await call('update_recipe', { recipe_id: created.recipeId, versionNote: 'just a thought' });
  } catch {
    refused = true;
  }
  assert(refused, 'a version note with no content change is refused, not silently ignored');

  // The edit's version points at what it replaced. Without this, no version has a parent, the diff
  // disclosure never appears, and "Make current" — which lives inside that disclosure — is
  // unreachable. That was the live bug: 56 of 56 versions had parent_version_id null.
  assert(
    pool.versions[1].parent_version_id === first.version_id,
    "an edit's version names the version it replaced as its parent, so there is something to diff",
  );

  // Branch from v1 with one changed ingredient: current must not move.
  const branched = await call('branch_recipe_version', {
    version_id: first.version_id,
    name: 'Fennel',
    note: 'Star anise dominates; fennel grows here.',
    ingredients: ['2 carrots', '1 onion', '2 tbsp fennel seed'],
  });
  assert(branched.branched && branched.versionNo === 3, 'branching mints the next number');
  assert(branched.isCurrent === false, 'branching does not make the new version current');
  assert(pool.recipesMeals[0].current_version_id === edited.versionId, 'current is still v2 after a branch');
  assert(pool.versions[2].parent_version_id === first.version_id, 'the branch records its parent for lineage');

  // The list says which is current and reports the parent number.
  const listed = await call('get_recipe_versions', { recipe_id: created.recipeId });
  assert(listed.versions.length === 3, 'the list has every version');
  assert(listed.versions.find((v) => v.versionNo === 2).isCurrent === true, 'v2 is flagged current');
  assert(listed.versions.find((v) => v.versionNo === 3).parentVersionNo === 1, 'the branch names v1 as its parent');

  // get_recipe_version returns the parent's snapshot too, so a diff needs no second call.
  const one = await call('get_recipe_version', { version_id: branched.versionId });
  assert(one.found && one.parent && one.parent.versionNo === 1, 'reading a branch returns the version it came from');
  assert(one.parent.snapshot.ingredients.join('|') === '2 carrots|1 onion', 'and that parent holds v1\'s content');

  // Batches: made, counted, and separate from the plan.
  const batch = await call('add_recipe_batch', { version_id: branched.versionId, made_on: '2026-11-30', note: 'Cleaner.' });
  assert(batch.added === true, 'a batch can be recorded against a non-current version');
  const batches = await call('list_recipe_batches', { version_id: branched.versionId });
  assert(batches.length === 1 && batches[0].madeOn === '2026-11-30', 'and read back with its date');
  const afterBatch = await call('get_recipe_versions', { recipe_id: created.recipeId });
  assert(afterBatch.versions.find((v) => v.versionNo === 3).batchCount === 1, 'the list counts it against v3');
  assert(afterBatch.plannedCount === 0, 'and the plan count is separate — nothing was planned');

  // Promote the branch: current moves AND the row becomes the snapshot.
  const promoted = await call('promote_recipe_version', { version_id: branched.versionId });
  assert(promoted.promoted && promoted.alreadyCurrent === false, 'promoting a branch changes current');
  assert(promoted.previousVersionNo === 2, 'and reports what it replaced');
  assert(pool.recipesMeals[0].current_version_id === branched.versionId, 'current is now the branch');
  assert(
    pool.recipesMeals[0].ingredients.join('|') === '2 carrots|1 onion|2 tbsp fennel seed',
    'the recipe row became the promoted snapshot, so every existing reader sees it',
  );

  // Promoting the current version is a no-op, not an error.
  const again = await call('promote_recipe_version', { version_id: branched.versionId });
  assert(again.promoted && again.alreadyCurrent === true, 'promoting what is already current is a no-op');

  // Fork makes a NEW RECIPE, not a version.
  const forked = await call('fork_recipe', {
    recipe_id: created.recipeId,
    mealName: 'Fish Stick Tacos',
    ingredients: ['12 fish sticks', '8 tortillas'],
  });
  assert(forked.forked === true, 'a fork produces a new recipe');
  assert(forked.forkedFromName === 'Stew', 'and records where it came from');
  assert(pool.recipesMeals.length === 2, 'the library now has two recipes');
  assert(
    pool.versions.filter((v) => v.recipe_id === forked.recipeId).length === 1,
    'the fork gets its own version 1, not a copy of the parent\'s history',
  );
  assert(
    pool.versions.filter((v) => v.recipe_id === created.recipeId).length === 3,
    'and the original still has its three versions',
  );

  // A version's note is editable; its snapshot is not. This is the difference that lets every
  // backfilled version replace "Created before versions existed" with the real reason.
  const noteEdited = await call('update_recipe_version', {
    version_id: branched.versionId,
    note: 'Fennel, not star anise — cleaner.',
    name: 'Fennel',
  });
  assert(noteEdited.updated === true, 'a version note can be changed after the version exists');
  assert(noteEdited.note === 'Fennel, not star anise — cleaner.', 'and the new note comes back');
  assert(noteEdited.name === 'Fennel', 'along with a name set in the same call');
  const listedAfterNote = await call('get_recipe_versions', { recipe_id: created.recipeId });
  assert(
    listedAfterNote.versions.find((v) => v.versionId === branched.versionId)?.note === 'Fennel, not star anise — cleaner.',
    'the list shows the amended note',
  );
  assert(
    pool.versions.find((v) => v.version_id === branched.versionId).snapshot.ingredients.length === 3,
    'and the frozen snapshot is untouched by a note edit',
  );

  // Blank means absent, so "no note" has one representation rather than two.
  const cleared = await call('update_recipe_version', { version_id: branched.versionId, note: '   ' });
  assert(cleared.note === null, 'a whitespace-only note is stored as null, not as empty text');

  // Sending neither field is a caller mistake, not a silent no-op.
  let refusedEmpty = false;
  try {
    await call('update_recipe_version', { version_id: branched.versionId });
  } catch {
    refusedEmpty = true;
  }
  assert(refusedEmpty, 'update_recipe_version refuses a call that changes nothing');

  // Deleting a version's recipe takes its history with it, and the fork survives by name.
  const del = await call('delete_recipe', { recipe_id: forked.recipeId });
  assert(del.deleted === true, 'the fork can be deleted like any recipe');
  assert(pool.versions.filter((v) => v.recipe_id === forked.recipeId).length === 0, 'its version history went with it');
  assert(pool.recipesMeals[0].forked_from_name === null, 'and the original is untouched');
}

// --- 3b. every column a tool names is a column some migration creates ------------------------
// The failure this exists for: `fork_recipe` wrote `forked_from_recipe_id` and `get_recipe` read it,
// and 0153 never added either. The live recipe detail page answered 500 while the board — which does
// not select those columns — looked perfectly healthy. A fake pool cannot catch that, because it has
// no columns; a grep can, and it catches the whole class rather than the one instance.
{
  const { readdirSync } = await import('node:fs');
  const migrationsDir = `${repo}db/migrations`;
  const migrationSql = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(`${migrationsDir}/${f}`, 'utf8'))
    .join('\n');

  // Columns the tools' own SQL names, for the tables this feature touches. Any column of
  // recipes_meals / recipe_versions / recipe_batches that a tool selects, writes or orders by must be
  // created somewhere in the migration stream.
  const toolSql = ['forkRecipeTool', 'getRecipeTool', 'getRecipeVersionsTool', 'getRecipeVersionTool',
    'promoteRecipeVersionTool', 'branchRecipeVersionTool', 'recipeBatchesTool', 'updateRecipeTool',
    'createRecipeTool', 'importRecipeTool']
    .map((name) => readFileSync(`${repo}plugins/recipes/src/${name}.ts`, 'utf8'))
    .join('\n');

  // Every table's columns, gathered from both `create table` bodies and every `add column` in the
  // stream. Not attributed per table: a column name that exists nowhere is the bug, and attributing
  // it would mean writing an SQL parser to catch a typo.
  const known = new Set();
  for (const match of migrationSql.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_]+)\s*\(([\s\S]*?)\n\);/g)) {
    for (const col of match[2].matchAll(/^\s{2}([a-z_]+)\s/gm)) known.add(col[1]);
  }
  for (const match of migrationSql.matchAll(/add column(?: if not exists)? ([a-z_]+)/g)) {
    known.add(match[1]);
  }
  // Columns that predate the migration files this check parses, or that live in 0002's create table
  // (which is included above, so these are only the ones a later file renamed or never restated).
  for (const col of ['recipe_id', 'user_id', 'meal_name', 'created_at', 'ingredients', 'instructions',
    'tags', 'prep_time', 'cook_time', 'servings', 'source_url', 'base_servings',
    'ingredient_structure_version', 'is_favorite', 'rating']) known.add(col);

  // Named explicitly rather than parsed from arbitrary SQL: a parser that guesses would be a second
  // place to be wrong. Each entry is "the column, and the tool that names it".
  const claimed = [
    'current_version_id', 'forked_from_recipe_id', 'forked_from_name',
    'version_id', 'version_no', 'name', 'note', 'snapshot', 'parent_version_id', 'author_id',
    'batch_id', 'made_on', 'plan_entry_id', 'created_by', 'recipe_id',
  ];
  const missing = claimed.filter((col) => !known.has(col) && toolSql.includes(col));
  assert(
    missing.length === 0,
    `every column the tools name exists in a migration${missing.length ? ` — missing: ${missing.join(', ')}` : ''}`,
  );
  assert(
    known.has('forked_from_recipe_id') && known.has('forked_from_name'),
    'the fork lineage columns are created by a migration, not assumed by the tools that use them',
  );
}

// --- 3c. the chat model is told that versions exist -------------------------------------------
// The tools were registered and reachable, and a chat turn still would not have used them: the
// recipes domain's one-line summary named only import/plan/scale/shopping, and branch/copy/promote
// stay behind list_tools/load_tools. A capability the model is not told about is one it will tell
// the person it does not have.
{
  const index = read('plugins/recipes/src/index.ts');
  const summary = index.match(/capabilitySummary:\s*\n?\s*'([^']+)'/)?.[1] ?? '';
  assert(summary.length > 0, 'the recipes domain declares a capabilitySummary, which is what the system prompt shows');
  for (const word of ['version', 'branch', 'copy', 'batch']) {
    assert(
      summary.toLowerCase().includes(word),
      `the domain summary mentions "${word}", so the model can discover it instead of denying it`,
    );
  }
  assert(
    /makes a NEW VERSION/.test(read('plugins/recipes/src/updateRecipeTool.ts')),
    'update_recipe tells the model that an edit mints a version',
  );
  assert(
    /Supply it whenever you make a content edit/.test(read('plugins/recipes/src/updateRecipeTool.ts')),
    'and that versionNote is the history entry, since a version without one shows no note',
  );
  assert(
    /'update_recipe'/.test(read('orchestrator/src/orchestrator/defaultToolSet.ts')),
    'update_recipe is in the everyday tool set, so a chat can edit without discovering anything first',
  );
}

// --- 4. the migration and the wiring ---------------------------------------------------------
{
  assert(
    /create table recipe_versions/.test(read('db/migrations/0153_recipe_versions.sql')),
    'the migration creates recipe_versions',
  );
  assert(
    /create table recipe_batches/.test(read('db/migrations/0153_recipe_versions.sql')),
    'and recipe_batches',
  );
  assert(
    /current_version_id/.test(read('db/migrations/0153_recipe_versions.sql')),
    'and points the recipe at a current version',
  );
  assert(
    /insert into recipe_versions[\s\S]*from recipes_meals/.test(read('db/migrations/0153_recipe_versions.sql')),
    'with a backfill so no existing recipe is left without a version',
  );
  const index = read('plugins/recipes/src/index.ts');
  for (const tool of [
    'get_recipe_versions',
    'get_recipe_version',
    'branch_recipe_version',
    'promote_recipe_version',
    'fork_recipe',
    'list_recipe_batches',
    'add_recipe_batch',
    'delete_recipe_batch',
  ]) {
    assert(index.includes(tool), `${tool} is registered`);
  }
}

if (process.exitCode) {
  console.error('\nrecipe version verification FAILED');
  process.exit(1);
}
console.log('\nrecipe version verification passed');
