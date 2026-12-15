/**
 * @file plugins/lists/src/productLookup.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — resolves or creates one product for a manual list add
 * @description
 * The lists-side half of docs/shopping-list.md's vocabulary. Unlike the recipes-side
 * productCatalog.ts, this never calls the LLM: a manual "add 2 onions" arrives already parsed by
 * the chat model (`amount`/`unit` are separate tool arguments), so the only work here is
 * normalize → alias lookup → create if genuinely new. The next meal-plan generation will reconcile
 * the product's buying unit and factors if the first manual add guessed them badly.
 *
 * Duplicated lookup SQL (rather than importing productCatalog.ts) follows the sibling-plugin
 * convention this codebase already uses for findOrCreateList and classifySection — plugins have no
 * cross-plugin exports map, and this is small enough that a first-ever plugin-to-plugin dependency
 * would cost more than it saves.
 *
 * @api-declaration
 * resolveOrCreateProduct(db, userId, itemName, unit) — the matching product row, creating a
 *   canonical product + alias on first sight
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import { normalizeProductName, normalizeUnit } from './shoppingFormat.js';

export interface ResolvedProduct {
  productId: string;
  name: string;
  buyingUnit: string;
  unitFactors: Record<string, number>;
  pantry: boolean;
}

interface ProductRow {
  product_id: string;
  name: string;
  buying_unit: string;
  unit_factors: Record<string, number>;
  pantry: boolean;
}

export async function resolveOrCreateProduct(
  db: DbSession,
  userId: string,
  itemName: string,
  unit: string | null,
): Promise<ResolvedProduct> {
  const cleaned = itemName.trim().replace(/\s+/g, ' ');
  const key = normalizeProductName(cleaned);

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
    const buyingUnit = normalizeUnit(unit ?? 'each') || 'each';
    const inserted = await db.query<ProductRow>(
      `insert into products (user_id, name, buying_unit) values ($1, $2, $3)
       on conflict (user_id, lower(name)) do nothing
       returning product_id, name, buying_unit, unit_factors, pantry`,
      [userId, cleaned.toLowerCase(), buyingUnit],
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
  if (!row) throw new Error(`productLookup: could not resolve or create product "${cleaned}"`);

  await db.query(`insert into product_aliases (product_id, user_id, alias) values ($1, $2, $3) on conflict do nothing`, [
    row.product_id,
    userId,
    key,
  ]);

  let buyingUnit = row.buying_unit;
  const requested = unit ? normalizeUnit(unit) : null;
  if (requested && normalizeUnit(buyingUnit) === 'each' && requested !== 'each') {
    buyingUnit = requested;
    await db.query(`update products set buying_unit = $1 where product_id = $2`, [buyingUnit, row.product_id]);
  }

  return {
    productId: row.product_id,
    name: row.name,
    buyingUnit,
    unitFactors: row.unit_factors ?? {},
    pantry: row.pantry,
  };
}
