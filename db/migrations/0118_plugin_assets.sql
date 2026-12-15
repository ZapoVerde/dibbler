-- Which tables and files a package owns: the purge manifest, recorded as data.
--
-- Why this exists
-- ---------------
-- Purging a package has to remove its tables, settings, credentials and files. The instinct is to
-- declare that list on the package's `info` — and that works right up until the moment you want to
-- purge, because the package may already be deleted and its declaration went with it.
--
-- So the declaration is registered at boot, the same pattern 0113 uses for setting and credential
-- names, and it outlives the package directory.
--
-- --- Why a table and not a comment ---
-- A machine-readable prefix on a `comment on table` would work until one typo silently changed
-- behaviour — the same class of bug as a misspelled manifest field. The purge sequence needs facts
-- it must not parse out of prose: who owns a table, and whether it can be dropped at all.
--
-- `droppable` is the column that earns its place. A table cannot be dropped while a core table
-- holds an FK into it (verified live: Postgres refuses, correctly), and that is a property of the
-- schema rather than of judgement. Recording it means the purge reads
-- a fact instead of re-deriving the foreign-key graph at runtime, and a new FK sets it false in the
-- migration that adds the FK.
--
-- --- Deliberately no rows here yet ---
-- The 24 installed packages do not declare `purge` metadata yet, and inventing rows for them would
-- be worse than having none: a wrong declaration is a purge that reports success and leaves data
-- behind. An empty table means "nothing has been declared", which the purge reports as such.
--
-- Same class as plugin_state (0115) and applied_migrations (0112): deployment metadata, not
-- household data. Read and written only by the purge path, admin-only at the route layer.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0118_plugin_assets.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

create table if not exists plugin_assets (
  plugin_id  text not null,
  kind       text not null check (kind in
               ('table','setting','credential','user_credential','user_integration_setting','file')),
  identifier text not null,
  -- Tables only. False when something outside the package depends on this table, so the purge must
  -- empty it rather than drop it. Left true for non-table kinds, where it is meaningless.
  droppable  boolean not null default true,
  -- Tables only: leaves-first order within one package, so a child row is deleted before its parent.
  -- Zero for non-table kinds.
  purge_order integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (plugin_id, kind, identifier)
);

comment on table plugin_assets is
  'What a package owns, recorded at boot from its info.purge declaration, so a purge still works after the package directory is deleted (docs/modularity.md §11).';
comment on column plugin_assets.droppable is
  'Tables only. False when a surviving table has an FK into this one, so the purge empties rather than drops it. Set by whichever migration adds that FK.';
comment on column plugin_assets.purge_order is
  'Tables only. Leaves first: a child table deletes its rows before its parent does.';

create index if not exists plugin_assets_by_plugin on plugin_assets (plugin_id);

grant select, insert, update, delete on plugin_assets to dibbler_app;

-- Deliberately NO grant to dibbler_agent (same boundary as 0112/0113/0115/0117).

commit;
