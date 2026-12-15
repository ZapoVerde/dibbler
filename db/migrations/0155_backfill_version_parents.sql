-- Backfill parent pointers on versions written before update_recipe recorded them.
--
-- Until 0153's follow-up, update_recipe minted every version with parent_version_id null. That is a
-- true fact about branches (they name the version they were forked from) but a *missing* fact about
-- an edit: an edit's predecessor is simply the version that was current before it. Without the
-- pointer a version has nothing to diff against — and "Make current" lived behind that diff in the
-- versions list, so those versions could not be promoted either.
--
-- The rule below is the only one that is true rather than guessed. Version numbers are assigned by
-- creation order within a recipe and never reused, so for a linear edit history `vN` was always made
-- from `v(N-1)`. Two guards keep it from inventing lineage:
--
--   * only rows whose parent is null are touched — a branch already knows its parent, which may be
--     any earlier version, not the one before it;
--   * only where a `v(N-1)` exists. A gap means a version was deleted, and the honest answer there is
--     "no predecessor recorded" rather than pointing at something two steps back.
--
-- A fork's first version is deliberately left alone: it was copied from another RECIPE, whose version
-- belongs to a different history, and pointing across recipes would be a lie the diff would try to
-- render. Its note already says "Copied from <name>".
--
-- Idempotent: re-running it finds nothing left to fill.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0155_backfill_version_parents.sql

update recipe_versions child
   set parent_version_id = parent.version_id
  from recipe_versions parent
 where child.parent_version_id is null
   and child.version_no > 1
   and parent.recipe_id = child.recipe_id
   and parent.version_no = child.version_no - 1;
