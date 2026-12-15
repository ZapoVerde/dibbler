-- Per-package migrations: the ledger learns which package a file belongs to.
--
-- Why this exists
-- ---------------
-- `db/migrations/` is one ordered stream applied once against an empty volume. That works while
-- every table is core, but an add-on that owns its own table cannot add one without editing a core
-- directory — which defeats the point of a self-contained package (docs/modularity.md §6.1).
--
-- So a package may now carry `plugins/<dir>/migrations/*.sql`, and `db/migrate.sh` discovers them
-- alongside the core stream. The ledger has to distinguish a core file from a package file, because
-- both are just filenames: `0001_init.sql` inside a package and inside `db/migrations/` are
-- different files that would collide on a filename-only key.
--
-- Keying on (plugin_id, filename) also gives purge something to delete: purging a package removes
-- its ledger rows so a later reinstall re-runs its migrations against an empty database, rather
-- than skipping them because they were once recorded.
--
-- `core` is the reserved plugin_id for everything in `db/migrations/`. It is a value, not a null,
-- so the key is never null in either column and `on conflict` behaves predictably.
--
-- Existing rows all become 'core', which is exactly right: every migration applied so far came from
-- the core stream.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0116_plugin_migrations.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

alter table applied_migrations
  add column if not exists plugin_id text not null default 'core';

comment on column applied_migrations.plugin_id is
  'Which package a migration file belongs to: ''core'' for db/migrations/, otherwise the package''s manifest id. Keyed with filename because the two directories can legitimately contain the same filename.';

-- Swap the primary key from filename to (plugin_id, filename). `drop constraint if exists` by its
-- conventional name covers both the inline and the default-named form.
alter table applied_migrations drop constraint if exists applied_migrations_pkey;
alter table applied_migrations
  add constraint applied_migrations_pkey primary key (plugin_id, filename);

-- The purge path reads this: one statement, "forget everything this package ever applied", without
-- touching core's own history.
create index if not exists applied_migrations_by_plugin on applied_migrations (plugin_id);

-- Deliberately no RLS and no grant to dibbler_app, unchanged from 0112: this is deployment
-- bookkeeping, not household data, and the app never reads it. `db/migrate.sh` runs as the
-- superuser, which is also why a package's DDL can run at all — dibbler_app has no CREATE on
-- public (verified: has_schema_privilege('dibbler_app','public','CREATE') = false).

commit;
