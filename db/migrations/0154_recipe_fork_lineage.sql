-- The two lineage columns `fork_recipe` writes and `get_recipe` reads, which 0153 omitted.
--
-- 0153 created versions and batches and added `recipes_meals.current_version_id`, but not
-- `forked_from_recipe_id` / `forked_from_name` — they were in the design and in the tools, and the
-- migration authoring skipped them. The result was a live outage of the recipe detail page: every
-- `get_recipe` selects both columns and every open recipe tab answered 500. The board was unaffected
-- because `get_recipes` does not select them, which is exactly why a check that only looks at the
-- list would have missed it.
--
-- What the columns are for: a copied recipe records where it came from, for one line of lineage on
-- the recipe page ("Copied from Burger Night"). The NAME is stored rather than joined, because it has
-- to survive the parent being deleted — at which point the line reads "Copied from Burger Night
-- (deleted)" and stops being a link. `on delete set null` on the id is what makes that work: the id
-- goes, the name stays.
--
-- No `forked_from_version_id`: a copy starts from a snapshot, but the version it started from is not
-- something the copy needs to name later, and storing it would invite "which version did this come
-- from" to be answered by a pointer that can dangle. The first entry in the copy's own version list
-- already says "Copied from <name>."
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0154_recipe_fork_lineage.sql

alter table recipes_meals
  add column if not exists forked_from_recipe_id uuid references recipes_meals(recipe_id) on delete set null,
  add column if not exists forked_from_name text;

comment on column recipes_meals.forked_from_recipe_id is
  'The recipe this was copied from, for the "Copied from …" line. Null for an original. ON DELETE SET NULL so a copy survives its parent being deleted.';
comment on column recipes_meals.forked_from_name is
  'The parent recipe''s name at copy time, kept so the lineage line survives the parent being deleted. Deliberately stored rather than joined.';
