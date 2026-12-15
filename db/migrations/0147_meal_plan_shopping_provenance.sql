-- Two facts the meal plan and the shopping list were each missing. Both are about a generated row
-- naming itself, so a person can act on it without opening a chat.
--
-- 1. `meal_plan_entries.shopping_generated_at` — a planned meal remembers that it has already been
--    turned into shopping rows. The duplicate check used to be `list_items.status = 'pending'`, so
--    ticking Thursday's onions off made the whole week look ungenerated and re-added all of it.
--    "This meal has been shopped for" is a fact about the meal, not about whichever list rows
--    happen to survive today. Cleared when an entry is replanned with a different recipe, because
--    the new meal has not been shopped for.
--
-- 2. `list_items.needed_for` — the planned meals a generated row exists for, e.g.
--    {Kale Salad, Stir Fry}. A reconciled line has lost the wording that said why it is there:
--    "1 bunch Kale" alone does not say which meal to drop, or even that a meal put it there. Naming
--    the meals is what makes a row removable in the UI. Manual adds leave it empty, which is the
--    honest answer — no planned meal needs them.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0147_meal_plan_shopping_provenance.sql
-- Or: db/migrate.sh apply

begin;

alter table meal_plan_entries add column shopping_generated_at timestamptz;

comment on column meal_plan_entries.shopping_generated_at is
  'When this planned meal was last turned into shopping-list rows; null means not yet generated. Cleared when the entry is replanned with a different recipe.';

-- Generation asks "which entries in this range have not been shopped for", so that is the filter.
-- Partial, because generated entries are never read by it.
create index meal_plan_entries_unsent
  on meal_plan_entries (user_id, planned_date)
  where shopping_generated_at is null;

alter table list_items add column needed_for text[] not null default '{}';

comment on column list_items.needed_for is
  'The planned meals this generated row exists for. Empty for items a person added directly. Shown on the Shopping list so a row can be removed knowingly.';

commit;
