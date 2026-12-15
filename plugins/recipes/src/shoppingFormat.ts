/**
 * @file plugins/recipes/src/shoppingFormat.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — product/unit normalization and shopping-line display
 * @description
 * Two jobs that both belong on the pure side of the reconciliation: a stable lookup key for a
 * product name or unit (so "Spring Onions", "spring onion" and "spring onions" resolve to one
 * alias), and the one place a stored amount becomes the string a shopper reads ("2 bunches Kale",
 * "~3 bulbs Garlic"). principles §7: the client displays what it is given; it does not decide
 * how to pluralize or when to round up.
 *
 * Rounding up is deliberate for count/purchase units — you cannot buy 3/8 of an onion, so a
 * fractional stored amount is shown as the smallest whole number that covers it. Measured units
 * (gram, milliliter) are never rounded up to a whole purchase; they are shown at their own
 * resolution, because the cook can measure them.
 *
 * @api-declaration
 * normalizeProductName(raw) — lowercase, whitespace-collapsed, conservative singular form
 * normalizeUnit(raw) — lowercase canonical spelling for the units this workspace actually writes
 * formatShoppingLine(amountBase, buyingUnit, name, estimated) — the display string, with "~" when
 *   the amount relied on an estimate
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const UNIT_ALIASES: Record<string, string> = {
  tablespoon: 'tablespoon',
  tablespoons: 'tablespoon',
  tbsp: 'tablespoon',
  teaspoon: 'teaspoon',
  teaspoons: 'teaspoon',
  tsp: 'teaspoon',
  cup: 'cup',
  cups: 'cup',
  clove: 'clove',
  cloves: 'clove',
  bulb: 'bulb',
  bulbs: 'bulb',
  head: 'head',
  heads: 'head',
  bunch: 'bunch',
  bunches: 'bunch',
  can: 'can',
  cans: 'can',
  tin: 'tin',
  tins: 'tin',
  jar: 'jar',
  jars: 'jar',
  packet: 'packet',
  packets: 'packet',
  pack: 'packet',
  packs: 'packet',
  bag: 'bag',
  bags: 'bag',
  box: 'box',
  boxes: 'box',
  bottle: 'bottle',
  bottles: 'bottle',
  slice: 'slice',
  slices: 'slice',
  gram: 'gram',
  grams: 'gram',
  g: 'gram',
  kilogram: 'kilogram',
  kilograms: 'kilogram',
  kg: 'kilogram',
  milliliter: 'milliliter',
  milliliters: 'milliliter',
  millilitre: 'milliliter',
  millilitres: 'milliliter',
  ml: 'milliliter',
  liter: 'litre',
  liters: 'litre',
  litre: 'litre',
  litres: 'litre',
  l: 'litre',
  each: 'each',
};

/**
 * Fixed metric-prefix conversion, kept separate from the workspace's product factors because it
 * is arithmetic, not a judgment call (principles §2). Returns null when the two units are not
 * in the same metric family.
 */
export function metricFactor(from: string, to: string): number | null {
  const f = normalizeUnit(from);
  const t = normalizeUnit(to);
  if (f === t) return 1;
  if (f === 'litre' && t === 'milliliter') return 1000;
  if (f === 'milliliter' && t === 'litre') return 0.001;
  if (f === 'kilogram' && t === 'gram') return 1000;
  if (f === 'gram' && t === 'kilogram') return 0.001;
  return null;
}

export function normalizeUnit(raw: string): string {
  const key = raw.trim().toLowerCase();
  return UNIT_ALIASES[key] ?? key;
}

/** The conservative singular form used for lookup keys. */
function singularName(s: string): string {
  if (s.length > 3 && s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (s.length > 3 && s.endsWith('oes')) return s.slice(0, -2);
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us')) return s.slice(0, -1);
  return s;
}

/** True when the name is already plural, so display must not add a second plural suffix. */
function isPluralName(name: string): boolean {
  const s = name.trim().toLowerCase();
  return singularName(s) !== s;
}

export function normalizeProductName(raw: string): string {
  let s = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  s = s.replace(/^(a|an|the)\s+/, '');
  return singularName(s);
}

/**
 * The display name: capitalized, and pluralized only for "each"-denominated products. A product
 * keeps the wording it was first created with, which may already be plural ("eggs", "tomatoes");
 * pluralizing that again is what rendered "12 Eggses".
 */
function displayName(name: string, count: number): string {
  const base = name.charAt(0).toUpperCase() + name.slice(1);
  if (count <= 1 || isPluralName(name)) return base;
  const lower = base.toLowerCase();
  if (lower.endsWith('s') || lower.endsWith('x') || lower.endsWith('ch') || lower.endsWith('sh')) return `${base}es`;
  if (lower.endsWith('o')) return `${base}es`;
  return `${base}s`;
}

function pluralUnit(unit: string, count: number): string {
  if (count <= 1) return unit;
  if (unit.endsWith('ch') || unit.endsWith('sh') || unit.endsWith('s') || unit.endsWith('x')) return `${unit}es`;
  return `${unit}s`;
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);
}

export function formatShoppingLine(
  amountBase: number | null,
  buyingUnit: string,
  name: string,
  estimated: boolean,
): string {
  if (amountBase === null) return displayName(name, 1);
  const unit = normalizeUnit(buyingUnit);
  const measured = unit === 'gram' || unit === 'milliliter' || unit === 'kilogram' || unit === 'litre';
  const shown = measured ? amountBase : Math.max(1, Math.ceil(amountBase - 1e-9));
  const prefix = estimated ? '~' : '';

  // "2 Red onions" / "1 Red onion" reads better than "2 each Red onion", so the count leads and
  // the product follows; other units keep the unit word in between.
  if (unit === 'each' || unit === '') return `${prefix}${shown} ${displayName(name, shown)}`;
  if (unit === 'gram') return `${prefix}${formatNumber(shown)} g ${displayName(name, 1)}`;
  if (unit === 'kilogram') return `${prefix}${formatNumber(shown)} kg ${displayName(name, 1)}`;
  if (unit === 'milliliter') return `${prefix}${formatNumber(shown)} ml ${displayName(name, 1)}`;
  if (unit === 'litre') return `${prefix}${formatNumber(shown)} L ${displayName(name, 1)}`;
  return `${prefix}${shown} ${pluralUnit(unit, shown)} ${displayName(name, 1)}`;
}
