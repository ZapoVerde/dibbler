/**
 * @file plugins/lists/src/addListItemTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — adds an item to a (possibly new) list, reconciled to a product
 * @description
 * Goes through findListById (the frontend's precise path) or findOrCreateList (chat's name path) so
 * "add milk to my grocery list" works in one call even if the list doesn't exist yet, and so a
 * shared list is never duplicated under the caller just because its name collides with one of their
 * own. Since db/migrations/0102_list_sharing.sql the DB trigger decides the row's owner and
 * attribution; this tool's supplied user_id is deliberately not trusted for either. Since
 * docs/shopping-list.md, an item is also resolved to a product
 * (productLookup.ts): the canonical "what you buy" row, with an optional amount expressed in that
 * product's buying unit. The chat model supplies amount/unit separately when the user says
 * "add 2 onions" — this tool never parses the quantity out of item_name itself.
 *
 * If a pending item for the same product already exists on the same list, the add merges into it
 * (summing amounts and appending the wording) rather than creating a second line. That is the
 * deterministic half of the duplicate fix: no LLM call, just a product_id lookup. A no-amount add
 * that already exists is reported back as already-on-list without changing the row.
 *
 * Section classification and the background Notion sync are unchanged and both best-effort.
 *
 * @api-declaration
 * createAddListItemTool(llm) — returns the add_list_item RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, best-effort LLM call,
 *                      best-effort background Notion IO)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given, and independently via db for the
 *                      background Notion sync), LLM]
 */

import { log } from '@dibbler/orchestrator/logger';
import type { LlmProvider } from '@dibbler/orchestrator/llm-types';
import { notifyListItemChanged } from '@dibbler/orchestrator/list-item-events';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { classifySection } from './classifySection.js';
import { findListById, findOrCreateList } from './listLookup.js';
import { resolveOrCreateProduct } from './productLookup.js';
import { formatShoppingLine, metricFactor, normalizeUnit } from './shoppingFormat.js';

const VALID_PRIORITIES = ['P1', 'P2', 'P3'];

interface AddListItemArgs {
  list_id?: string;
  list_name?: string;
  item_name: string;
  amount?: number;
  unit?: string;
  priority?: string;
  due_at?: string;
}

function isAddListItemArgs(value: unknown): value is AddListItemArgs {
  const v = value as Record<string, unknown>;
  if (
    typeof value !== 'object' ||
    value === null ||
    ((typeof v.list_id !== 'string' || v.list_id === '') &&
      (typeof v.list_name !== 'string' || v.list_name === '')) ||
    typeof v.item_name !== 'string' ||
    v.item_name === ''
  ) {
    return false;
  }
  if (v.priority !== undefined && !VALID_PRIORITIES.includes(v.priority as string)) return false;
  if (v.due_at !== undefined && typeof v.due_at !== 'string') return false;
  if (v.amount !== undefined && (typeof v.amount !== 'number' || !Number.isFinite(v.amount) || v.amount <= 0)) return false;
  if (v.unit !== undefined && typeof v.unit !== 'string') return false;
  return true;
}

export function createAddListItemTool(llm: LlmProvider): RegisteredTool {
  return {
    definition: {
      name: 'add_list_item',
      description:
        'Add an item to a list. Shopping and grocery items belong on the official Shopping list by default: call get_shopping_list first and pass its list_id. Only use a different list when the user names that list or explicitly asks for a new or separate one. ' +
        'Pass amount and unit separately when the user gives a quantity (e.g. item_name "onions", amount 2, unit "each"), so the item is ' +
        'reconciled by product instead of being stored as the phrase "2 onions".',
      parameters: {
        type: 'object',
        properties: {
          list_id: { type: 'string', description: 'The exact list to add to (preferred when known; from get_lists).' },
          list_name: { type: 'string', description: 'The name of the list to add the item to. Ignored when list_id is given. For shopping items prefer get_shopping_list and its list_id.' },
          item_name: { type: 'string', description: 'The item itself, without a quantity (e.g. "onions", "milk").' },
          amount: { type: 'number', description: 'Optional: how many, when the user gave a quantity.' },
          unit: { type: 'string', description: 'Optional: the unit for amount (e.g. "each", "bunch", "clove", "gram", "litre").' },
          priority: { type: 'string', enum: VALID_PRIORITIES, description: 'Optional: P1 (urgent) through P3 (whenever). Only set when the user explicitly asks for it.' },
          due_at: { type: 'string', description: 'Optional: ISO timestamp this item is due by.' },
        },
        required: ['item_name'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isAddListItemArgs(args)) {
        throw new Error(
          'add_list_item requires item_name and either list_id or a non-empty list_name; amount (if given) must be a positive number, unit a string, priority P1/P2/P3, due_at a string',
        );
      }

      // The frontend passes list_id so two same-named lists (one shared with you, one your own)
      // never merge; chat passes list_name and gets find-or-create semantics.
      let listId: string;
      let listName: string;
      let created: boolean;
      if (args.list_id) {
        const found = await findListById(ctx.db, ctx.userId, args.list_id);
        if (!found) throw new Error(`add_list_item: no visible list with id ${args.list_id}`);
        listId = found.listId;
        listName = found.name;
        created = false;
      } else {
        const resolved = await findOrCreateList(ctx.db, ctx.userId, args.list_name!);
        listId = resolved.listId;
        listName = resolved.name;
        created = resolved.created;
      }

      let section: string | null = null;
      const listRow = await ctx.db.query<{ section_order: string[] }>(`select section_order from lists where list_id = $1`, [listId]);
      const sectionOrder = listRow[0]?.section_order ?? [];
      if (sectionOrder.length > 0) {
        try {
          section = await classifySection(llm, sectionOrder, args.item_name);
        } catch (err) {
          log.error(`section classification failed for "${args.item_name}" on list ${listId} (item still added, unsectioned)`, err);
        }
      }

      const product = await resolveOrCreateProduct(ctx.db, ctx.userId, args.item_name, args.unit ?? null);
      const unit = args.unit ? normalizeUnit(args.unit) : null;
      let amountBase: number | null = null;
      if (args.amount !== undefined) {
        if (unit === null || unit === normalizeUnit(product.buyingUnit)) amountBase = args.amount;
        else {
          const factor = product.unitFactors[unit] ?? metricFactor(unit, product.buyingUnit);
          amountBase = factor === null ? null : args.amount * factor;
        }
        if (amountBase !== null && !Number.isFinite(amountBase)) amountBase = null;
      }
      const displayName = args.amount !== undefined
        ? formatShoppingLine(amountBase ?? args.amount, args.unit ?? product.buyingUnit, product.name, false)
        : args.item_name.trim();
      const rawLine = args.amount !== undefined
        ? `${args.amount}${args.unit ? ` ${args.unit}` : ''} ${args.item_name.trim()}`
        : null;

      const pending = await ctx.db.query<{
        item_id: string;
        amount_base: string | number | null;
        raw_line: string | null;
        estimated: boolean;
        added_by: string | null;
      }>(
        `select item_id, amount_base, raw_line, estimated, added_by
           from list_items
          where list_id = $1 and product_id = $2 and status = 'pending' and archived_at is null
          order by created_at desc limit 1`,
        [listId, product.productId],
      );

      if (pending[0]) {
        const existingBase = pending[0].amount_base === null ? null : Number(pending[0].amount_base);
        if (args.amount === undefined || existingBase === null || amountBase === null) {
          return {
            itemId: pending[0].item_id,
            listId,
            listName,
            itemName: displayName,
            productId: product.productId,
            priority: args.priority ?? null,
            dueAt: args.due_at ?? null,
            listWasCreated: created,
            merged: true,
          };
        }
        const mergedBase = existingBase + amountBase;
        const mergedName = formatShoppingLine(mergedBase, product.buyingUnit, product.name, pending[0].estimated);
        const mergedRaw = [pending[0].raw_line, rawLine].filter(Boolean).join(' + ');
        await ctx.db.query(
          `update list_items set amount_base = $2, amount = $2, unit = $3, item_name = $4, raw_line = $5 where item_id = $1`,
          [pending[0].item_id, mergedBase, product.buyingUnit, mergedName, mergedRaw],
        );
        // The merged row belongs to the member who originally added it, so any mirror of it lives
        // in that member's account — not necessarily the caller's.
        notifyListItemChanged({
          kind: 'upserted',
          ownerUserId: pending[0].added_by ?? ctx.userId,
          item: {
            itemId: pending[0].item_id,
            itemName: mergedName,
            listName,
            status: 'pending',
            completedAt: null,
          },
        });
        return {
          itemId: pending[0].item_id,
          listId,
          listName,
          itemName: mergedName,
          productId: product.productId,
          priority: args.priority ?? null,
          dueAt: args.due_at ?? null,
          listWasCreated: created,
          merged: true,
        };
      }

      const rows = await ctx.db.query<{ item_id: string }>(
        `insert into list_items (list_id, user_id, item_name, section, priority, due_at, product_id, amount, unit, amount_base, estimated, raw_line)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false, $11) returning item_id`,
        [
          listId,
          ctx.userId,
          displayName,
          section,
          args.priority ?? null,
          args.due_at ?? null,
          product.productId,
          args.amount ?? null,
          args.unit ?? null,
          amountBase,
          rawLine,
        ],
      );
      const itemId = rows[0]!.item_id;

      notifyListItemChanged({
        kind: 'upserted',
        ownerUserId: ctx.userId,
        item: { itemId, itemName: displayName, listName, status: 'pending', completedAt: null },
      });

      return {
        itemId,
        listId,
        listName,
        itemName: displayName,
        productId: product.productId,
        priority: args.priority ?? null,
        dueAt: args.due_at ?? null,
        listWasCreated: created,
        merged: false,
      };
    },
  };
}
