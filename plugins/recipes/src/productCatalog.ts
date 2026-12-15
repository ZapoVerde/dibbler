/**
 * @file plugins/recipes/src/productCatalog.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — reads and writes the workspace's product vocabulary
 * @description
 * The `products` / `product_aliases` half of docs/shopping-list.md. This module moves rows; it
 * never decides which product a line means (that is the LLM assignment in
 * canonicalizeShoppingLines.ts) and never decides what the line should say (shoppingFormat.ts).
 *
 * findOrCreateProduct is deliberately tolerant on the write side: a product may already exist
 * under a different spelling (looked up through product_aliases), and a concurrent add may have
 * created the canonical name between the lookup and the insert. Both cases resolve to the existing
 * row rather than minting a near-duplicate — the exact problem the vocabulary exists to solve.
 *
 * @api-declaration
 * loadCatalog(db, userId) — every product + its aliases, for in-memory matching
 * findOrCreateProduct(db, userId, proposal) — resolve by canonical name or alias, else insert;
 *   merges any new unit factors onto an existing row and registers the original spelling as an alias
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import { normalizeProductName, normalizeUnit } from './shoppingFormat.js';
import type { Product } from './shoppingTypes.js';

interface ProductRow {
  product_id: string;
  name: string;
  buying_unit: string;
  unit_factors: Record<string, number>;
  pantry: boolean;
}

interface AliasRow {
  product_id: string;
  alias: string;
}

export interface ProductProposal {
  name: string;
  buyingUnit: string;
  factors: Record<string, number>;
  pantry: boolean;
  /** The ingredient wording that led here, registered as an alias so the next week matches. */
  alias?: string;
}

export function normalizeFactors(factors: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [unit, factor] of Object.entries(factors)) {
    const normalized = normalizeUnit(unit);
    if (normalized && Number.isFinite(factor) && factor > 0) out[normalized] = factor;
  }
  return out;
}

export async function loadCatalog(db: DbSession, userId: string): Promise<Product[]> {
  const products = await db.query<ProductRow>(
    `select product_id, name, buying_unit, unit_factors, pantry from products where user_id = $1 order by created_at`,
    [userId],
  );
  const aliases = await db.query<AliasRow>(`select product_id, alias from product_aliases where user_id = $1`, [userId]);

  const aliasesByProduct = new Map<string, string[]>();
  for (const row of aliases) {
    if (!aliasesByProduct.has(row.product_id)) aliasesByProduct.set(row.product_id, []);
    aliasesByProduct.get(row.product_id)!.push(row.alias);
  }

  return products.map((row) => ({
    productId: row.product_id,
    name: row.name,
    buyingUnit: row.buying_unit,
    unitFactors: normalizeFactors(row.unit_factors ?? {}),
    pantry: row.pantry,
    aliases: aliasesByProduct.get(row.product_id) ?? [],
  }));
}

export async function findOrCreateProduct(
  db: DbSession,
  userId: string,
  proposal: ProductProposal,
): Promise<Product> {
  const name = proposal.name.trim().replace(/\s+/g, ' ').toLowerCase();
  const key = normalizeProductName(name);
  const factors = normalizeFactors(proposal.factors);

  const existing = await db.query<ProductRow>(
    `select p.product_id, p.name, p.buying_unit, p.unit_factors, p.pantry
       from products p
      where p.user_id = $1
        and (lower(p.name) = $2
             or exists (select 1 from product_aliases a where a.product_id = p.product_id and a.alias = $2))
      limit 1`,
    [userId, key],
  );

  let row = existing[0];
  if (!row) {
    const inserted = await db.query<ProductRow>(
      `insert into products (user_id, name, buying_unit, unit_factors, pantry)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (user_id, lower(name)) do nothing
       returning product_id, name, buying_unit, unit_factors, pantry`,
      [userId, name, proposal.buyingUnit.trim().toLowerCase(), JSON.stringify(factors), proposal.pantry],
    );
    row = inserted[0];
    if (!row) {
      const raced = await db.query<ProductRow>(
        `select product_id, name, buying_unit, unit_factors, pantry from products where user_id = $1 and lower(name) = $2 limit 1`,
        [userId, key],
      );
      row = raced[0];
    }
  }
  if (!row) throw new Error(`productCatalog: could not create or find product "${name}"`);

  const mergedFactors = { ...normalizeFactors(row.unit_factors ?? {}), ...factors };
  let buyingUnit = row.buying_unit;
  // A product first seen through a manual add defaults to "each"; a later proposal with a real
  // buying unit corrects it rather than leaving milk denominated in "each" forever.
  if (normalizeUnit(buyingUnit) === 'each' && normalizeUnit(proposal.buyingUnit) !== 'each') {
    buyingUnit = proposal.buyingUnit.trim().toLowerCase();
    await db.query(`update products set buying_unit = $1 where product_id = $2`, [buyingUnit, row.product_id]);
  }
  if (Object.keys(mergedFactors).length !== Object.keys(normalizeFactors(row.unit_factors ?? {})).length) {
    await db.query(`update products set unit_factors = $1::jsonb where product_id = $2`, [JSON.stringify(mergedFactors), row.product_id]);
  }

  const aliases = new Set<string>([normalizeProductName(row.name), ...(proposal.alias ? [normalizeProductName(proposal.alias)] : [])]);
  for (const alias of aliases) {
    await db.query(
      `insert into product_aliases (product_id, user_id, alias) values ($1, $2, $3) on conflict do nothing`,
      [row.product_id, userId, alias],
    );
  }

  return {
    productId: row.product_id,
    name: row.name,
    buyingUnit,
    unitFactors: mergedFactors,
    pantry: row.pantry,
    aliases: [...aliases],
  };
}
