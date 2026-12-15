/**
 * @file plugins/recipes/src/canonicalizeShoppingItems.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — forced-schema LLM call, reconciles ingredient wordings onto the
 *   workspace's product vocabulary
 * @description
 * The one judgement call in shopping reconciliation, and the reason it is an LLM call rather than
 * string matching: "1 zest of 1 lemon" and "2 lemons" are the same purchase, while "canned diced
 * tomatoes" and "3 tomatoes" are not. The model sees the workspace's existing products (names,
 * buying units, known factors) plus every unmatched ingredient wording from this batch, and
 * assigns each to an existing product or proposes a new one.
 *
 * It is given the whole batch at once, not one line at a time, so two recipes' "1 cup kale" and "2
 * cups kale" become one estimate for three cups rather than two independently rounded guesses.
 * Factors it returns are persisted by the caller, so the same estimate is never asked for again.
 *
 * The response is index-aligned to the input, the same anti-misattribution rule
 * structureIngredientsWithLlm.ts uses — a model that drops, merges or reorders items would
 * otherwise apply one product's amount to another. A malformed call is not fatal: the caller falls
 * back to one product per wording, so a bad batch still produces a usable list.
 *
 * @api-declaration
 * canonicalizeShoppingItems(llm, items, catalog) — one LineAssignment per input item, in order;
 *   falls back to one-product-per-wording (and logs) if the model's call is unusable
 *
 * @contract
 *   assertions:
 *     purity:          impure (calls the LLM)
 *     state_ownership: []
 *     external_io:     [LLM, via the LlmProvider passed in]
 */

import type { LlmProvider, ToolDefinition } from '@dibbler/orchestrator/llm-types';
import { log } from '@dibbler/orchestrator/logger';
import { normalizeUnit } from './shoppingFormat.js';
import type { LineAssignment, Product } from './shoppingTypes.js';

export interface ItemToAssign {
  /** The structured `item` wording, e.g. "spring onions". */
  item: string;
  /** Every unit this wording appeared with in the batch, e.g. ["clove", "bulb"]. */
  units: string[];
  /** Original lines, for the model's context only (never echoed back). */
  raws: string[];
}

interface CanonicalizeResult {
  items: { productName: string; buyingUnit: string; factors: Record<string, number>; pantry: boolean }[];
}

function isCanonicalizeResult(value: unknown, expectedLength: number): value is CanonicalizeResult {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.items) || v.items.length !== expectedLength) return false;
  return v.items.every((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const e = entry as Record<string, unknown>;
    if (typeof e.productName !== 'string' || e.productName.trim() === '') return false;
    if (typeof e.buyingUnit !== 'string' || e.buyingUnit.trim() === '') return false;
    if (typeof e.pantry !== 'boolean') return false;
    if (typeof e.factors !== 'object' || e.factors === null) return false;
    return Object.values(e.factors as Record<string, unknown>).every((n) => typeof n === 'number' && n > 0);
  });
}

const canonicalizeTool: ToolDefinition = {
  name: 'canonicalize_shopping_items',
  description: 'Map each ingredient wording onto one purchasable product, proposing a buying unit and unit conversions where needed.',
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: 'Exactly one entry per input item, in the same order — do not merge, split, drop or reorder items.',
        items: {
          type: 'object',
          properties: {
            productName: {
              type: 'string',
              description:
                'The purchasable product, singular and lower-case, e.g. "garlic", "red onion", "spring onion". ' +
                'Never include a preparation word (zest, juice, grated, sliced). Reuse an existing product name exactly when it is the same purchase.',
            },
            buyingUnit: {
              type: 'string',
              description:
                'The unit you actually buy this in: "bulb" for garlic, "each" for an onion/lemon/egg, "bunch" for kale or herbs, ' +
                '"gram"/"milliliter" for measured goods, or a packaging word ("can", "jar", "packet", "bottle").',
            },
            factors: {
              type: 'object',
              description:
                'How many buying units one of each given unit is, for the units this item appeared with. ' +
                'Example for garlic with buyingUnit "bulb": {"clove": 0.1}. Estimate when the deployment table has no factor; ' +
                'omit a unit rather than inventing precision you do not have.',
              additionalProperties: { type: 'number' },
            },
            pantry: {
              type: 'boolean',
              description: 'True for staples an install is assumed to have (salt, pepper, oil, water, common dried spices), so they do not become shopping lines.',
            },
          },
          required: ['productName', 'buyingUnit', 'factors', 'pantry'],
          additionalProperties: false,
        },
      },
    },
    required: ['items'],
    additionalProperties: false,
  },
};

function fallback(items: ItemToAssign[]): LineAssignment[] {
  return items.map((item) => ({
    productName: item.item,
    buyingUnit: item.units[0] ?? 'each',
    factors: {},
    pantry: false,
  }));
}

export async function canonicalizeShoppingItems(
  llm: LlmProvider,
  items: ItemToAssign[],
  catalog: Product[],
): Promise<LineAssignment[]> {
  if (items.length === 0) return [];

  const catalogLines =
    catalog.length === 0
      ? '(none yet)'
      : catalog
          .map(
            (p) =>
              `- ${p.name} (buying unit: ${p.buyingUnit}; known units: ${
                Object.keys(p.unitFactors).length ? Object.entries(p.unitFactors).map(([u, f]) => `${u}=${f}`).join(', ') : 'none'
              }${p.pantry ? '; pantry staple' : ''})`,
          )
          .join('\n');

  const itemLines = items
    .map((item, i) => `${i + 1}. "${item.item}" — units used: ${item.units.join(', ') || '(none)'} — from: ${item.raws.join(' | ')}`)
    .join('\n');

  try {
    const turn = await llm.complete(
      [
        {
          role: 'system',
          content:
            'You reconcile recipe ingredient wordings into the deployment\'s shopping vocabulary. For each item, decide what the ' +
            'shopper actually buys and always answer by calling canonicalize_shopping_items with exactly one entry per input item, ' +
            'in the same order. Reuse an existing product name exactly when it is the same purchase. Rules: (1) genuinely ' +
            'different purchases stay separate — red onion, brown onion and spring onion are three products; canned diced ' +
            'tomatoes is not fresh tomatoes; coconut milk is not dairy milk. (2) Different preparations of the same base product ' +
            'are one product — zest of lemon, lemon juice and a lemon are all "lemon"; garlic paste is a separate jarred product, ' +
            'but grated/finely chopped garlic is garlic. (3) Choose the unit the shopper buys in, not the unit the recipe writes ' +
            'in, and give a factor for every recipe unit you were shown. (4) Mark true pantry staples (salt, pepper, water, ' +
            'cooking oil, common dried spices) as pantry. (5) Do not invent a factor when you genuinely cannot estimate one; ' +
            'omit that unit instead.',
        },
        {
          role: 'user',
          content: `Known products:\n${catalogLines}\n\nIngredients to reconcile:\n${itemLines}`,
        },
      ],
      [canonicalizeTool],
      { forceTool: 'canonicalize_shopping_items' },
    );

    const call = turn.toolCalls.find((c) => c.name === 'canonicalize_shopping_items');
    if (!call || !isCanonicalizeResult(call.arguments, items.length)) {
      throw new Error(`canonicalizeShoppingItems: unusable call: ${JSON.stringify(call?.arguments)}`);
    }

    return call.arguments.items.map((entry) => ({
      productName: entry.productName,
      buyingUnit: entry.buyingUnit,
      factors: Object.fromEntries(
        Object.entries(entry.factors).map(([unit, factor]) => [normalizeUnit(unit), factor]).filter(([unit]) => unit !== ''),
      ),
      pantry: entry.pantry,
    }));
  } catch (err) {
    log.error(
      `canonicalizeShoppingItems: ${items.length} ingredient wording(s) could not be reconciled; falling back to one product per wording`,
      err,
    );
    return fallback(items);
  }
}
