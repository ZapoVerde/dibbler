// Proves the Shopping list's two provenance lines stay distinguishable, that a generated row can say
// which planned meal needs it, and that a generation run names the window it actually covered.
//
// Three properties, all of which a previous pass could not express:
//
//   1. **Wordings and meals are different questions.** `provenanceFor` answers "what wording produced
//      this amount" ("1 bunch + 2 cups"); `neededForText` answers "which meal put this here". A row
//      can have either, both, or neither, and collapsing them would make one of the two unreadable.
//   2. **A plain item says nothing about meals.** `neededFor` is empty for something a person typed,
//      and an empty `Needed for ` sentence would imply a meal exists and simply is not named — the
//      wrong answer for a hand-added row.
//   3. **A rolling window has to be spelled out.** The default generation range is the next seven
//      days, not a calendar week, so "for this week" is not a sentence the view can write honestly;
//      it says the dates instead. `lib/dateRange.ts` is the one implementation, shared with the meal
//      plan's week label.
//
// These modules are pure and Node 22 strips types natively, so this loads the real source rather
// than a dist copy — same approach as verify-view-registry.mjs.
//
// Run: node scripts/verify-shopping-provenance.mjs   (from frontend/)

import { formatDateRange } from '../src/lib/dateRange.ts';
import { neededForText, provenanceFor } from '../src/views/shoppingViewFormat.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const item = (overrides) => ({
  itemId: 'i1',
  listId: 'l1',
  listName: 'Shopping List',
  listOwnerId: 'u1',
  listOwnerName: 'Alice',
  section: null,
  itemName: '1 bunch Kale',
  status: 'pending',
  priority: null,
  dueAt: null,
  createdAt: '2026-11-18T00:00:00Z',
  completedAt: null,
  addedBy: null,
  addedByName: null,
  completedBy: null,
  completedByName: null,
  productId: 'p1',
  amount: 1,
  unit: 'bunch',
  amountBase: 1,
  estimated: false,
  rawLine: null,
  neededFor: [],
  ...overrides,
});

// --- a generated row names its meals; a hand-added one does not ---
assert(
  neededForText(item({ neededFor: ['Kale Salad', 'Stir Fry'] })) === 'Needed for Kale Salad, Stir Fry',
  'a generated row says which meals need it, in one sentence',
);
assert(
  neededForText(item({ neededFor: ['Kale Salad'] })) === 'Needed for Kale Salad',
  'one meal reads naturally too',
);
assert(neededForText(item({ neededFor: [] })) === null, 'a hand-added item claims no meal');
assert(neededForText(item({ neededFor: ['', '  '] })) === null, 'blank meal names never produce a dangling sentence');

// --- the wording line is unchanged and independent ---
assert(
  provenanceFor(item({ rawLine: '1 bunch + 2 cups' })) === '1 bunch + 2 cups',
  'the original wordings still show as the parenthetical when they add information',
);
assert(provenanceFor(item({ rawLine: '1 bunch kale', itemName: '1 bunch Kale' })) === null, 'and are hidden when they say nothing new');
assert(
  provenanceFor(item({ rawLine: '1 bunch + 2 cups', neededFor: ['Kale Salad'] })) === '1 bunch + 2 cups',
  'the two lines coexist: a row can have both a wording and a meal',
);

// --- a rolling window is named by its dates, not called "this week" ---
// The default range is seven days from today, so a Saturday shop covers Saturday-to-Friday and
// "this week" would be wrong twice over. These are the shapes that sentence can take.
assert(
  formatDateRange('2026-11-21', '2026-11-27') === '21 – 27 Nov 2026',
  'a window inside one month says the month once',
);
assert(
  formatDateRange('2026-11-29', '2026-12-05') === '29 Nov – 5 Dec 2026',
  'a window spanning two months names each end’s own month',
);
assert(
  formatDateRange('2026-12-29', '2027-01-04') === '29 Dec 2026 – 4 Jan 2027',
  'a window spanning a new year keeps both years',
);
assert(
  formatDateRange('2026-11-21', '2026-11-21') === '21 Nov 2026',
  'a single day is not written as a range to itself',
);

if (process.exitCode) {
  console.error('\nshopping provenance verification FAILED');
  process.exit(1);
}
console.log('\nshopping provenance verification passed');
