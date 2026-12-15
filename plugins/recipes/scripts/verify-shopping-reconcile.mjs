// Pure-logic checks for the shopping reconciliation: the parts that decide what one buying line
// says and when two wordings collapse. No Postgres/LLM here — the tools' own verify scripts prove
// the wiring; this proves the derivation (principles §2's arithmetic half).

import { formatShoppingLine, metricFactor, normalizeProductName, normalizeUnit } from '../dist/shoppingFormat.js';
import { reconcileShoppingLines } from '../dist/reconcileShoppingLines.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const assign = (entries) => new Map(entries.map(([key, value]) => [normalizeProductName(key), value]));

const product = (overrides) => ({
  productId: 'p',
  name: 'garlic',
  buyingUnit: 'bulb',
  unitFactors: {},
  pantry: false,
  aliases: [],
  ...overrides,
});

// --- normalization gives one key for one thing, without conflating different purchases ---
assert(normalizeProductName('Spring Onions') === 'spring onion', 'case and plural collapse to one alias key');
assert(
  normalizeProductName('red onion') !== normalizeProductName('brown onion') &&
    normalizeProductName('brown onion') !== normalizeProductName('spring onion'),
  'red, brown and spring onions stay distinct products',
);
assert(normalizeProductName('canned diced tomatoes') !== normalizeProductName('tomatoes'), 'canned and fresh tomatoes stay distinct');

// --- buying-unit display: fractional amounts round up; estimates are marked ---
assert(formatShoppingLine(0.375, 'each', 'red onion', false) === '1 Red onion', '3/8 of an onion displays as one onion (rounded up)');
assert(formatShoppingLine(2.2, 'each', 'lemon', false) === '3 Lemons', 'a fractional count rounds up to a whole purchase');
assert(formatShoppingLine(1, 'bunch', 'kale', false) === '1 bunch Kale', 'singular unit reads naturally');
assert(formatShoppingLine(2, 'bunch', 'kale', false) === '2 bunches Kale', 'units pluralize with the count');
assert(formatShoppingLine(2, 'bunch', 'kale', true) === '~2 bunches Kale', 'an estimated amount is marked with ~');
assert(formatShoppingLine(350, 'gram', 'flour', false) === '350 g Flour', 'measured amounts are not rounded to a purchase unit');
assert(formatShoppingLine(null, 'each', 'guacamole', false) === 'Guacamole', 'a line with no amount shows just the product');
assert(formatShoppingLine(12, 'each', 'eggs', false) === '12 Eggs', 'an already-plural name is not pluralized twice');
assert(formatShoppingLine(2, 'each', 'red onions', false) === '2 Red onions', 'already-plural multiword names keep their wording');
assert(formatShoppingLine(2, 'each', 'tomatoes', false) === '2 Tomatoes', 'plural -oes names do not become -oeses');
assert(formatShoppingLine(2, 'each', 'tomato', false) === '2 Tomatoes', 'a singular name still pluralizes');
assert(formatShoppingLine(2, 'each', 'glass', false) === '2 Glasses', 'a singular name ending in s still takes -es');

// --- metric prefixes convert deterministically ---
assert(metricFactor('litre', 'milliliter') === 1000, 'litres convert to millilitres');
assert(metricFactor('kilogram', 'gram') === 1000, 'kilograms convert to grams');
assert(metricFactor('cup', 'gram') === null, 'an unknown cross-family unit has no metric factor');

// --- reconciliation groups by product and sums in the buying unit ---
{
  const garlic = product({ productId: 'garlic', unitFactors: { clove: 0.1 } });
  const assignments = assign([['garlic', { product: garlic, estimatedUnits: [] }]]);
  const items = reconcileShoppingLines(
    [
      { item: 'garlic', amount: 3, unit: 'clove', raw: '3 cloves garlic' },
      { item: 'garlic', amount: 1, unit: 'bulb', raw: '1 bulb garlic' },
      { item: 'garlic', amount: null, unit: null, raw: 'garlic, to taste' },
    ],
    assignments,
  );
  assert(items.length === 1, 'three garlic wordings become one product line');
  assert(Math.abs(items[0].amountBase - 1.3) < 1e-9, 'cloves and bulbs sum in the buying unit (1.3 bulbs)');
  assert(items[0].provenance.length === 3, 'every original wording is kept as provenance');
  assert(
    formatShoppingLine(items[0].amountBase, items[0].buyingUnit, items[0].productName, items[0].estimated) === '2 bulbs Garlic',
    '1.3 bulbs displays as the two bulbs you actually buy',
  );
}

// --- preparations of one base product merge; genuinely different products do not ---
{
  const lemon = product({ productId: 'lemon', name: 'lemon', buyingUnit: 'each' });
  const tomatoes = product({ productId: 'tomatoes', name: 'tomatoes', buyingUnit: 'each' });
  const canned = product({ productId: 'canned tomatoes', name: 'canned diced tomatoes', buyingUnit: 'can' });
  const assignments = assign([
    ['lemon', { product: lemon, estimatedUnits: [] }],
    ['lemon juice', { product: lemon, estimatedUnits: [] }],
    ['lemon zest', { product: lemon, estimatedUnits: [] }],
    ['tomatoes', { product: tomatoes, estimatedUnits: [] }],
    ['canned diced tomatoes', { product: canned, estimatedUnits: [] }],
  ]);
  const items = reconcileShoppingLines(
    [
      { item: 'lemon', amount: 2, unit: 'each', raw: '2 lemons' },
      { item: 'lemon juice', amount: 2, unit: 'tablespoon', raw: '2 tbsp lemon juice' },
      { item: 'lemon zest', amount: 1, unit: 'each', raw: 'zest of 1 lemon' },
      { item: 'tomatoes', amount: 3, unit: 'each', raw: '3 tomatoes' },
      { item: 'canned diced tomatoes', amount: 2, unit: 'can', raw: '2 cans diced tomatoes' },
    ],
    assignments,
  );
  const lemonLine = items.find((i) => i.productId === 'lemon');
  assert(lemonLine.amountBase === 3 && lemonLine.provenance.length === 3, 'lemon, lemon juice and lemon zest are one purchase');
  assert(items.some((i) => i.productId === 'tomatoes') && items.some((i) => i.productId === 'canned tomatoes'), 'fresh and canned tomatoes remain separate products');
}

// --- an unconvertible unit contributes provenance but no invented amount ---
{
  const kale = product({ productId: 'kale', name: 'kale', buyingUnit: 'bunch' });
  const items = reconcileShoppingLines(
    [
      { item: 'kale', amount: 1, unit: 'bunch', raw: '1 bunch kale' },
      { item: 'kale', amount: 2, unit: 'cup', raw: '2 cups kale' },
    ],
    assign([['kale', { product: kale, estimatedUnits: [] }]]),
  );
  assert(items[0].amountBase === 1, 'the cups do not get silently converted into bunches');
  assert(items[0].provenance.includes('2 cups kale'), 'the unconverted wording is still visible');
}

// --- a factor that came from this batch is marked estimated; a stored one is not ---
{
  const kale = product({ productId: 'kale', name: 'kale', buyingUnit: 'bunch', unitFactors: { cup: 0.25 } });
  const estimated = reconcileShoppingLines(
    [{ item: 'kale', amount: 2, unit: 'cup', raw: '2 cups kale' }],
    assign([['kale', { product: kale, estimatedUnits: ['cup'] }]]),
  );
  assert(estimated[0].estimated === true, 'a newly estimated factor marks the line');
  const known = reconcileShoppingLines(
    [{ item: 'kale', amount: 2, unit: 'cup', raw: '2 cups kale' }],
    assign([['kale', { product: kale, estimatedUnits: [] }]]),
  );
  assert(known[0].estimated === false, 'a factor already in the catalog does not mark the line');
}

// --- pantry staples are reconciled but never become shopping lines ---
{
  const salt = product({ productId: 'salt', name: 'salt', buyingUnit: 'each', pantry: true });
  const items = reconcileShoppingLines(
    [{ item: 'salt', amount: 1, unit: 'teaspoon', raw: '1 tsp salt' }],
    assign([['salt', { product: salt, estimatedUnits: [] }]]),
  );
  assert(items.length === 0, 'a pantry product is dropped from the shopping list');
}

// --- every line names the meal it came from, and one row collects all of them ---
{
  const kale = product({ productId: 'kale', name: 'kale', buyingUnit: 'bunch' });
  const items = reconcileShoppingLines(
    [
      { item: 'kale', amount: 1, unit: 'bunch', raw: '1 bunch kale', meal: 'Kale Salad', planEntryId: 'e1' },
      { item: 'kale', amount: 1, unit: 'bunch', raw: '1 bunch kale', meal: 'Stir Fry', planEntryId: 'e2' },
      { item: 'kale', amount: 1, unit: 'bunch', raw: '1 bunch kale', meal: 'Kale Salad', planEntryId: 'e3' },
    ],
    assign([['kale', { product: kale, estimatedUnits: [] }]]),
  );
  assert(items[0].meals.length === 2, 'two meals needing one product are both named, de-duplicated');
  assert(items[0].meals[0] === 'Kale Salad' && items[0].meals[1] === 'Stir Fry', 'in first-seen order');
  assert(items[0].entryIds.length === 3, 'every plan entry is kept, even when two share a name');
  assert(
    items[0].entryIds.includes('e1') && items[0].entryIds.includes('e3'),
    'so clearing one planned helping of a recipe cannot clear the other’s row',
  );
  assert(items[0].amountBase === 3, 'and naming the meals does not change the summed amount');
}

// --- unit normalization keeps metric families distinct so prefixes can convert ---
assert(normalizeUnit('litres') === 'litre' && normalizeUnit('ml') === 'milliliter', 'litre and millilitre stay distinct units');
assert(normalizeUnit('Bunches') === 'bunch', 'unit case/plural normalizes');

if (process.exitCode) {
  console.error('\nshopping reconciliation verification FAILED');
  process.exit(1);
}
console.log('\nshopping reconciliation verification passed');
