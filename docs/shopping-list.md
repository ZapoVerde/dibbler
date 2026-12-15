# The Shopping List — a dedicated, reconciled list

*A working note for the feature built on `db/migrations/0076_shopping_list.sql`. Read alongside
`principles.md` §2 (the LLM reasons; nothing else does) and §8 (the five kinds of code).*

## The problem this solves

The generic Lists primitive stores a free-text `item_name` per row. Meal-plan generation wrote one
row per recipe ingredient line, so a week's list arrived as 44–66 lines including
`2 onions` next to `3/8 red onion`, `3 cup Kale` next to `1 bunch kale`, and
`1 zest of 1 lemon` next to `2 tablespoon lemon juice`. The amount was already structured upstream
(`recipeIngredientSchema.ts`), then deliberately concatenated back into a string at the last step
(`aggregateScaledIngredients.ts`), which is exactly where identity was lost.

## The model

A shopping line is a **product** (what you buy) plus an **amount in that product's buying unit**.
Red onions, brown onions and spring onions are three products. Garlic is one product whose buying
unit is the bulb, with a factor from cloves. Lemon is one product whose buying unit is each;
zest/juice are preparations of it, not separate products.

- `products` — the deployment vocabulary. `name`, `buying_unit`, `unit_factors jsonb`
  (measurement/count unit → buying units, e.g. `{"clove": 0.1}`), `pantry`, unique on
  `(user_id, lower(name))`.
- `product_aliases` — every spelling that resolves to a product (`spring onions` → spring onion),
  unique on `(user_id, alias)`. The canonical name is always its own alias.
- `list_items` gains `product_id`, `amount`, `unit`, `amount_base`, `estimated`, `raw_line`,
  `archived_at`. `item_name` stays as the rendered display line, for the UI, Notion, and legacy rows.
- `lists` gains `is_shopping` (one per user) and `done_retention_days`.

## Reconciliation

Two entry points, one vocabulary.

**Meal-plan generation** (`plugins/recipes`): the already-structured, already-scaled ingredients are
flattened into `{item, amount, unit, raw}` lines. Each is matched deterministically against the
catalog by normalized alias; the misses go to **one** forced-schema LLM call that assigns each to an
existing product or proposes a new one (`name`, `buying_unit`, `factors`, `pantry`). The prompt
states the two rules that matter: never merge genuinely different purchases (red vs brown vs spring
onion; canned vs fresh tomatoes; milk vs coconut milk), and do merge preparations of the same base
product. Proposed factors are persisted on the product, so the same conversion is never re-guessed —
the "stab" happens once per product, not once per week.

**Manual adds** (`plugins/lists`): `add_list_item` takes optional `amount`/`unit` (the chat model
splits "2 onions" itself), resolves the product deterministically, and merges into an existing
pending row for that product instead of adding a second line. No LLM call on the common path.

Amounts are stored fractionally in buying units and only rounded up for display
(`3/8 red onion` → `1 red onion`), because you cannot buy 3/8 of an onion. A line whose amount came
from an estimated factor is flagged `estimated` and rendered with a `~`.

## Lifecycle

Ticking an item sets `status='done'` + `completed_at` as before. `get_list_items` and
`get_shopping_list` lazily archive done rows older than their list's `done_retention_days` and
filter `archived_at is null`, so `include_done` is a real window (three days on the shopping list)
rather than an ever-growing history. Nothing is hard-deleted.

## Generation is once per meal, and every row names its meal (and its entry)

A generation run covers **seven days from today**, not a calendar week. The case that decided it is
shopping on a Saturday for Sunday-to-Wednesday: a week-aligned window answered Saturday with just
Saturday, so the shop for the coming week found nothing to buy. A rolling window answers it with
Saturday-Friday, covers the meals being shopped for, and never changes shape by weekday. Disliking
the default is a date away — an explicit start/end is honoured as given — and the result echoes the
window it actually covered so a view can print the dates. That is deliberate: "for this week" is not
a sentence a rolling window can honestly produce.

A planned meal records `meal_plan_entries.shopping_generated_at` when it has been turned into
shopping rows, and generation only considers entries that have not. That replaced a duplicate check
keyed on `list_items.status = 'pending'` on the target list, which had two defects: ticking the
shop off made the whole week look ungenerated (the next run re-added everything), and adding a
Friday meal to an already-shopped week re-added the week rather than Friday.

The timestamp is per entry, because "this meal has been shopped for" is a fact about the meal. It is
cleared when an entry is replanned with a different recipe, since the replacement has not been
shopped for. `regenerate: true` is the explicit escape hatch for "I changed the recipe, do it again".

Each generated row also carries `list_items.needed_for` (`{Kale Salad, Stir Fry}`) — the planned
meals it exists for, for reading — and `needed_for_entry_ids`, the plan entries behind those names,
for identity. A reconciled line has lost the wording that said why it is there, so `1 bunch Kale` on
its own cannot answer "is it safe to remove this?", and the Shopping view shows `Needed for Kale
Salad, Stir Fry` beneath the line. Items a person added directly leave both empty.

A row that no remaining entry needs is deleted; a shared row loses only the cleared entry. That
sequence lives in `plugins/recipes/src/clearShoppingForEntry.ts` and is used by all three actions
that can orphan a row — removing a meal, clearing a day, and replacing or displacing the occupant
of a slot — because the rule the meal plan follows is "whatever happens to a planned meal happens
to the shopping it produced". Nothing deletes a row a person has already ticked off: that is a
record of what was bought, not a plan.

Two helpings of one recipe are why the ids exist: `needed_for` is labels only, so "Pancakes on
Tuesday and Pancakes on Saturday" collapses to one name, and clearing Saturday would have stripped
the row Tuesday still needs (`db/migrations/0148_meal_plan_entry_identity.sql`).

## Deliberate limits

- Cross-dimension merges with no factor stay unmerged and visible (`Kale — 1 bunch`, with
  `+ 2 cups` shown as provenance), rather than inventing a density.
- Adding a new meal to an already-generated week merges its products into existing pending rows
  (summing amounts and appending to `needed_for`) rather than rewriting the list; it still does not
  reconcile a second batch back into rows that have already been ticked off.
- Expiry archives the Postgres row but does not yet archive the mirrored Notion page; a done item
  stays visible in Notion. Flagged, not hidden.
