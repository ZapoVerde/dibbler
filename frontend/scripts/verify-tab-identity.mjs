// Proves a tab's identity, and therefore that "open this recipe in its own tab" does what it says.
//
// Before targets, a tab was identified by its view type alone, so every view was open exactly once.
// That is the rule this file replaces, and the four things below are what replace it:
//
//   1. Two records of the same view are two tabs; the same record is one tab, focused.
//   2. The board is not the recipe: a targetless lookup never matches a tab with a target.
//   3. Clicking a card while the board is in front opens a new tab rather than replacing the board —
//      the claim path only ever applies to a landing state (blank, or an empty chat draft).
//   4. A summon with no target still behaves like every existing singleton view: focus, else claim,
//      else open.
//
// `lib/tabIdentity.ts` imports nothing at runtime, so Node 22's type stripping loads the real module
// — the same approach as verify-tab-work.mjs. The LRU cap is deliberately not exercised here: it
// consults the unsaved-work registry and lives in hooks/tabModel.ts, under verify-tab-cap below.
//
// Run: node scripts/verify-tab-identity.mjs   (from frontend/)

import {
  applySummonPlan,
  planSummon,
  tabKey,
  findViewTab,
} from '../src/lib/tabIdentity.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const NOW = 1_000;
let ids = 0;
const newId = () => `tab-${++ids}`;

/** A tab as the store holds it, with only the fields identity cares about. */
function tab(type, over = {}) {
  return { id: newId(), type, title: type, lastUsedAt: 0, ...over };
}

const board = tab('recipes', { id: 'board', title: 'Recipes' });

// --- 1. a view can be open once per record ----------------------------------------------------
{
  const plan = planSummon([board], 'board', 'recipes', 'recipe-1', 'Chicken Parmigiana', NOW, newId);
  assert(plan.kind === 'open', 'a recipe opens a new tab even though the board is in front');
  assert(plan.tab.target === 'recipe-1', 'and the tab carries the record it shows');
  assert(plan.tab.title === 'Chicken Parmigiana', 'and is labelled with the recipe, not the view');

  const tabs = applySummonPlan([board], plan, NOW);
  assert(tabs.length === 2, 'the board is still open behind it');

  const again = planSummon(tabs, 'board', 'recipes', 'recipe-1', 'Chicken Parmigiana', NOW + 5);
  assert(again.kind === 'focus' && again.tabId === tabs[1].id, 'clicking the same recipe again focuses its tab, it does not open a second');

  const other = planSummon(tabs, 'board', 'recipes', 'recipe-2', 'Pad Thai', NOW + 6, newId);
  assert(other.kind === 'open', 'a different recipe opens its own tab');
  const three = applySummonPlan(tabs, other, NOW + 6);
  assert(three.length === 3, 'so two recipes and the board are open at once');
  assert(
    three.filter((t) => t.type === 'recipes' && t.target === 'recipe-1').length === 1,
    'and the first recipe is still exactly one tab',
  );
}

// --- 2. the board and a recipe are different destinations -------------------------------------
{
  const boardTab = tab('recipes', { id: 'b' });
  const recipeTab = tab('recipes', { id: 'r', target: 'recipe-1' });
  assert(tabKey(boardTab) === 'recipes', 'a targetless tab is keyed by its type');
  assert(tabKey(recipeTab) === 'recipes:recipe-1', 'a targeted tab is keyed by its type and target');
  assert(findViewTab([boardTab, recipeTab], 'recipes', undefined)?.id === 'b', 'a targetless lookup finds the board, not the recipe');
  assert(findViewTab([boardTab, recipeTab], 'recipes', 'recipe-1')?.id === 'r', 'and a targeted lookup finds the recipe, not the board');
  assert(findViewTab([boardTab, recipeTab], 'recipes', 'recipe-9') === undefined, 'an unopened record is not found');

  // The bug this catches: `summon('recipes')` must not steal the recipe tab, and must not be
  // satisfied by it either.
  const plan = planSummon([recipeTab], 'r', 'recipes', undefined, 'Recipes', NOW);
  assert(plan.kind === 'open', 'a targetless summon with only a recipe tab open opens the board');
}

// --- 3. the claim path is only for a landing tab ----------------------------------------------
{
  const blank = tab('blank', { id: 'blank', title: 'New tab' });
  const plan = planSummon([blank], 'blank', 'recipes', undefined, 'Recipes', NOW);
  assert(plan.kind === 'claim' && plan.tab.id === 'blank', 'a blank tab is claimed in place');
  assert(plan.tab.type === 'recipes' && plan.tab.target === undefined, 'and becomes the targetless view');

  const claimed = applySummonPlan([blank], plan, NOW);
  assert(claimed[0].type === 'recipes' && claimed.length === 1, 'claiming replaces the landing tab rather than adding one');

  const emptyChat = tab('chat', { id: 'chat', title: 'New chat' });
  assert(
    planSummon([emptyChat], 'chat', 'recipes', undefined, 'Recipes', NOW).kind === 'claim',
    'an empty chat draft is claimable too, as it always was',
  );

  const realChat = tab('chat', { id: 'live', chatId: 'chat-1', title: 'Dinner ideas' });
  assert(
    planSummon([realChat], 'live', 'recipes', undefined, 'Recipes', NOW).kind === 'open',
    'but a real conversation is never replaced',
  );

  // The board itself is real content: this is the whole "click a card opens a new tab" rule.
  assert(
    planSummon([board], 'board', 'recipes', 'recipe-1', 'Chicken Parmigiana', NOW, newId).kind === 'open',
    'the board is never claimed, which is why a card opens a new tab',
  );
}

// --- 4. a view with no target still behaves like a singleton -----------------------------------
{
  const lists = tab('lists', { id: 'lists' });
  const focus = planSummon([lists], 'lists', 'lists', undefined, 'Lists', NOW);
  assert(focus.kind === 'focus' && focus.tabId === 'lists', 'summoning a view that is already open focuses it');
  assert(
    planSummon([], null, 'lists', undefined, 'Lists', NOW, newId).kind === 'open',
    'and opens it when nothing is open',
  );

  // Two summons of the same targetless type must never produce two tabs.
  const first = planSummon([board], 'board', 'mealplan', undefined, 'Meal Plans', NOW, newId);
  const afterFirst = applySummonPlan([board], first, NOW);
  const second = planSummon(afterFirst, board.id, 'mealplan', undefined, 'Meal Plans', NOW + 1, newId);
  assert(second.kind === 'focus', 'a second summon of the same targetless view focuses rather than duplicates');
}

// --- 5. focus touches the tab it focuses ------------------------------------------------------
{
  const a = tab('recipes', { id: 'a', target: 'recipe-1', lastUsedAt: 0 });
  const b = tab('recipes', { id: 'b', target: 'recipe-2', lastUsedAt: 0 });
  const next = applySummonPlan([a, b], { kind: 'focus', tabId: 'a' }, 5000);
  assert(next.find((t) => t.id === 'a').lastUsedAt === 5000, 'focusing a tab records that it was the one used');
  assert(next.find((t) => t.id === 'b').lastUsedAt === 0, 'and leaves the other tab alone — the LRU order depends on it');
}

if (process.exitCode) {
  console.error('\ntab identity verification FAILED');
  process.exit(1);
}
console.log('\ntab identity verification passed');
