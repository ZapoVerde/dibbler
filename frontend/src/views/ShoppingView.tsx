/**
 * @file frontend/src/views/ShoppingView.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the loaded shopping list, the include-done filter, the generation result, and the add-item drafts
 * @description
 * The /shopping route's stateful owner. It loads the shopping list through api/client (including or
 * excluding ticked items), adds items, ticks items off, removes them, and can generate a list from
 * the next seven days' meals, holding the one copy of the loaded list, the include-done filter, the generation
 * result, loading/error, and the add-item drafts plus its focus ref. The section grouping and
 * provenance derivations live in shoppingViewFormat.ts, so this file is state, effects, the calls
 * that keep that state current, and the render tree.
 *
 * Removing a row is the same delete_list_item call whether it was typed in or generated, but a
 * generated row first says which planned meal needs it (neededForText). That sentence is the
 * difference between a decision and a guess about the kale.
 *
 * Inclusion of done items is the single filter, and changing it re-loads. An amount is optional but
 * must be a positive finite number when typed; the form clears and refocuses the item input only
 * after a successful add. Nothing here decides how lines are reconciled — that happens server-side.
 *
 * @api-declaration
 * ShoppingView — the /shopping route; takes the API key and renders pending/ticked groups plus the add-item form.
 * @contract
 *   assertions:
 *     purity:          impure (loads the list and mutates it through api/client)
 *     state_ownership: [loaded shopping list, include-done filter, generation result, add-item drafts, loading/error, generating, add/complete in-flight guards, item input ref]
 *     external_io:     [api/client]
 */

import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '../api/client';
import type {
  CompleteListItemResult,
  GenerateShoppingListResult,
  ListItem,
  ShoppingListResult,
} from '../api/types';
import { Button, EmptyState, GroupHeading, GroupList, Input, Page, SectionLabel, StickyForm, confirmDialog } from '../ui';
import { groupBySection, neededForText, provenanceFor } from './shoppingViewFormat';
import { formatDateRange } from '../lib/dateRange';
import type { PluginMenuItem } from '../lib/viewRegistry';
import './ShoppingView.css';

interface ShoppingViewProps {
  apiKey: string | null;
  /** The member-facing catalogue. Shopping is core, but one of its two actions calls a package's
   *  tool (`generate_shopping_list_from_meal_plan` lives in plugins/recipes). Required, matching
   *  every other catalogue consumer: an optional prop with an empty default would make "the caller
   *  forgot" look like "recipes is off", and the button would silently vanish. */
  plugins: readonly PluginMenuItem[];
}

export default function ShoppingView({ apiKey, plugins }: ShoppingViewProps) {
  const [data, setData] = useState<ShoppingListResult | null>(null);
  const [includeDone, setIncludeDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<GenerateShoppingListResult | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [newUnit, setNewUnit] = useState('');
  const [addingItem, setAddingItem] = useState(false);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const itemInputRef = useRef<HTMLInputElement>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      setData(await callTool<ShoppingListResult>('get_shopping_list', { include_done: includeDone }, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load the shopping list');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeDone]);

  async function addItem() {
    if (addingItem) return;
    if (!data || !newItemName.trim()) return;
    const amount = newAmount.trim() === '' ? undefined : Number(newAmount);
    if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) {
      setError('amount must be a positive number');
      return;
    }
    setAddingItem(true);
    try {
      await callTool(
        'add_list_item',
        {
          list_name: data.listName,
          item_name: newItemName.trim(),
          ...(amount !== undefined ? { amount } : {}),
          ...(newUnit.trim() ? { unit: newUnit.trim() } : {}),
        },
        apiKey,
      );
      setNewItemName('');
      setNewAmount('');
      setNewUnit('');
      await reload();
      itemInputRef.current?.focus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add item');
    } finally {
      setAddingItem(false);
    }
  }

  async function completeItem(item: ListItem) {
    if (completingId) return;
    setCompletingId(item.itemId);
    try {
      await callTool<CompleteListItemResult>('complete_list_item', { item_id: item.itemId, list_name: item.listName }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to tick item off');
    } finally {
      setCompletingId(null);
    }
  }

  async function removeItem(item: ListItem) {
    const neededFor = neededForText(item);
    const ok = await confirmDialog({
      title: `Remove “${item.itemName}”?`,
      body: neededFor
        ? `${neededFor} — removing it now means buying it yourself, or dropping that meal from the plan.`
        : 'This removes it from the shopping list.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await callTool('delete_list_item', { item_id: item.itemId }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to remove item');
    }
  }

  async function generateFromMealPlan() {
    setGenerating(true);
    setGenerated(null);
    try {
      // No dates: the tool's default is a rolling seven days from today, which is the shop-ahead
      // case (Saturday for Sunday–Wednesday) without anyone having to think about a week boundary.
      const result = await callTool<GenerateShoppingListResult>('generate_shopping_list_from_meal_plan', {}, apiKey);
      setGenerated(result);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to generate the shopping list');
    } finally {
      setGenerating(false);
    }
  }

  // Recipes is the owner of `generate_shopping_list_from_meal_plan`; Meal Plans is the view it
  // reads. Both are the same package, so either being off means the same thing here.
  const mealPlanEnabled = plugins.some(
    (plugin) => plugin.enabled && plugin.views.some((view) => view.type === 'mealplan' || view.type === 'recipes'),
  );

  const items = data?.items ?? [];
  const pending = items.filter((item) => item.status === 'pending');
  const done = items.filter((item) => item.status === 'done');
  const bySection = groupBySection(pending);

  function renderItem(item: ListItem) {
    const provenance = provenanceFor(item);
    const neededFor = neededForText(item);
    return (
      <li key={item.itemId} className={item.status === 'done' ? 'done' : ''}>
        <label>
          <input
            type="checkbox"
            checked={item.status === 'done'}
            disabled={item.status === 'done' || completingId === item.itemId}
            onChange={() => completeItem(item)}
          />
          <span
            className={`shopping-line${item.estimated ? ' estimated' : ''}`}
            title={item.estimated ? 'Amount estimated from a unit conversion' : undefined}
          >
            {item.itemName}
          </span>
          {provenance && <span className="shopping-provenance">({provenance})</span>}
          {neededFor && <span className="shopping-needed">{neededFor}</span>}
        </label>
        {/* A row that a meal put there says which meal, so removing it is a decision rather than a
            guess. A plain item still gets the control — it is the same delete, with nothing extra
            to read. */}
        <button
          type="button"
          className="shopping-remove"
          aria-label={`Remove ${item.itemName}`}
          title={neededFor ? `Remove — ${neededFor}` : 'Remove from the list'}
          onClick={() => removeItem(item)}
        >
          ✕
        </button>
      </li>
    );
  }

  return (
    <Page>
      {error && <div className="error-banner">{error}</div>}

      <div className="shopping-toolbar">
        <label>
          <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} />
          show ticked (last 3 days)
        </label>
        {/* The generation tool belongs to plugins/recipes, so with that add-on off the call would
            fail with "unknown tool". Offering a button that cannot work is worse than not offering
            it, and the sentence says why rather than leaving the absence unexplained. */}
        {mealPlanEnabled ? (
          <Button type="button" onClick={generateFromMealPlan} disabled={generating} title="The next seven days of planned meals">
            {generating ? 'Generating…' : 'Generate from the next 7 days’ meals'}
          </Button>
        ) : (
          <span className="shopping-hint">
            Meal planning is turned off, so there is no plan to generate from.
          </span>
        )}
      </div>

      {generated && (
        <p className="shopping-generated">
          Added {generated.itemsAdded.length} item(s) to “{generated.listName}” for{' '}
          {formatDateRange(generated.range.from, generated.range.to)}
          {generated.itemsSkipped.length > 0 && `, skipped ${generated.itemsSkipped.length} already pending`}
          {generated.mealsAlreadyGenerated.length > 0 &&
            `; ${generated.mealsAlreadyGenerated.length} meal(s) were already shopped for`}
          .
          {generated.mealsWithoutServings.length > 0 &&
            ` ${generated.mealsWithoutServings.join(', ')} ${
              generated.mealsWithoutServings.length === 1 ? 'has' : 'have'
            } no serving count, so nothing was added for ${generated.mealsWithoutServings.length === 1 ? 'it' : 'them'}.`}
          {generated.mealsWithErrors.length > 0 &&
            ` Could not read the ingredients for ${generated.mealsWithErrors.join(', ')} — try again, or check the recipe.`}
        </p>
      )}

      {loading && !data && <EmptyState>Loading…</EmptyState>}
      {!loading && data && items.length === 0 && (
        <EmptyState>Nothing on the shopping list. Add an item below, or generate one from the next 7 days’ meals.</EmptyState>
      )}

      {data && pending.length > 0 && (
        <section className="list-group">
          <GroupHeading>{data.listName}</GroupHeading>
          {[...bySection.entries()].map(([section, sectionItems]) => (
            <div key={section} className="list-section">
              {section && <SectionLabel as="h3">{section}</SectionLabel>}
              <GroupList>{sectionItems.map(renderItem)}</GroupList>
            </div>
          ))}
        </section>
      )}

      {includeDone && done.length > 0 && (
        <section className="list-group shopping-ticked">
          <GroupHeading>Ticked</GroupHeading>
          <GroupList>{done.map(renderItem)}</GroupList>
        </section>
      )}

      <StickyForm
        onSubmit={(e) => {
          e.preventDefault();
          addItem();
        }}
      >
        <Input
          ref={itemInputRef}
          value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          placeholder="Item name"
        />
        <Input
          className="shopping-amount"
          type="number"
          min="0"
          step="any"
          value={newAmount}
          onChange={(e) => setNewAmount(e.target.value)}
          placeholder="Amount"
        />
        <Input
          className="shopping-unit"
          value={newUnit}
          onChange={(e) => setNewUnit(e.target.value)}
          placeholder="Unit (each, bunch…)"
        />
        <Button type="submit" variant="create" disabled={addingItem}>
          Add
        </Button>
      </StickyForm>
    </Page>
  );
}
