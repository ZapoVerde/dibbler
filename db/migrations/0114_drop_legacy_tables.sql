-- Drop seven tables that do not belong to Dibbler.
--
-- `canon_facts`, `characters`, `locations`, `scenes`, `scene_presence`, `context_stack_presets` and
-- `context_stack_slots` are legacy schema from another app (canon memory, scene/character locations,
-- prompt context stacks). They were applied to this database by mistake: that app's migrations
-- pointed at `dibbler-postgres`, so its DDL landed here instead of in its own database.
--
-- Nothing in Dibbler references them. No Dibbler table has a foreign key to any of them, and no
-- Dibbler query names them — the migration replay that rebuilds Dibbler's schema from
-- db/migrations/ produces 89 tables, and these seven are exactly the remainder.
--
--   no FK from any Dibbler table   (checked: pg_constraint)
--   no view or function references  (checked: pg_views, pg_proc)
--   no code reference               (checked: orchestrator/, plugins/, frontend/)
--
-- What is being discarded: 0 rows in five of the seven. The originating app's live database keeps
-- its own copies; the stray rows here were a subset. A data-only dump of all seven was taken
-- before this migration ran and can be replayed if anything turns out to be missing.
--
-- Order matters only for the foreign keys among these tables themselves: children before parents,
-- or let the CASCADE handle it. CASCADE is explicit here so this file cannot fail on an unexpected
-- dependent object — but if it ever drops more than these seven, that is a signal someone added a
-- real dependency and this migration must be revisited, not re-run.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0114_drop_legacy_tables.sql
-- Or: db/migrate.sh apply

begin;

-- Children first, so the intent is readable and a failure names the real dependency.
drop table if exists scene_presence cascade;
drop table if exists context_stack_slots cascade;
drop table if exists canon_facts cascade;
drop table if exists scenes cascade;
drop table if exists characters cascade;
drop table if exists locations cascade;
drop table if exists context_stack_presets cascade;

commit;
