-- A generated shopping row needs to know which *plan entries* it was generated for, not just which
-- meal names. `needed_for text[]` (0147) holds the labels a person reads; it cannot be the identity.
--
-- The hole: plan pancakes on Tuesday and again on Saturday, generate the shopping list, then clear
-- Saturday. `needed_for` says {Pancakes} on the flour row and cannot distinguish the two, so
-- clearing Saturday strips Pancakes off a row Tuesday's plan still needs. Naming the entries by id
-- is what makes "clearing a date clears its shopping" safe to do unconditionally, which is the rule
-- the meal-plan view now follows.
--
-- `needed_for` stays as the display labels, derived from the remaining entries whenever this list
-- changes, so the Shopping view keeps its "Needed for Pancakes" line without a join into a package's
-- table (Shopping is core; recipe tables are not core's to read).
--
-- Rows generated before this migration have labels and no ids. Removal falls back to matching the
-- label for those, which is the old behaviour and only ambiguous in the duplicate-recipe case that
-- this column exists to fix; nothing is guessed or backfilled, because which of two same-named
-- entries produced an old row is not recoverable.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0148_meal_plan_entry_identity.sql
-- Or: db/migrate.sh apply

begin;

alter table list_items add column needed_for_entry_ids uuid[] not null default '{}';

comment on column list_items.needed_for_entry_ids is
  'The meal_plan_entries this generated shopping row exists for. Identity for removal; needed_for holds the labels shown to a person.';

-- Removal asks "which pending rows does this entry feed", which is this filter.
create index list_items_needed_for_entry_ids
  on list_items using gin (needed_for_entry_ids);

commit;
