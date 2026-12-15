-- Which package version last ran against this database.
--
-- Why this exists
-- ---------------
-- Keeping a package's data when it is disabled or uninstalled (docs/modularity.md §11) creates one
-- hazard the rest of the lifecycle does not: a *downgrade*. Restore an older image, or roll a
-- deploy back, and the old code reads columns written by newer code — mis-parsed JSON, wrong
-- assumptions about a column's meaning, silently corrupted rows. Nothing errors; that is what makes
-- it worse than a crash.
--
-- So each package's version is recorded at boot, and a build older than the record refuses to load
-- that package with a message naming both versions. The two ways out are stated in the message:
-- install the newer build, or purge the package's data.
--
-- Deliberately a column per package rather than a row per boot: this is a high-water mark, not a
-- history. "The newest code that has ever run here" is the only fact a downgrade check needs, and a
-- log would grow without answering a different question.
--
-- Deliberately NOT keyed to applied_migrations: a package can ship a new version with no schema
-- change at all, and a version with migrations but no successful boot is not a shape this can
-- express. The boot is the moment we know the code ran.
--
-- Same class as plugin_state (0115) and applied_migrations (0112): deployment metadata, not
-- household data, so no RLS. dibbler_app writes it at boot; dibbler_agent gets nothing, for the
-- same reason it gets nothing on the other two — the agent reads household data, not deployment
-- configuration.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0117_plugin_data_version.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

create table if not exists plugin_data_version (
  plugin_id   text primary key,
  version     text not null,
  recorded_at timestamptz not null default now()
);

comment on table plugin_data_version is
  'The newest package version that has booted against this database. A build older than the row refuses to load that package — see docs/modularity.md §11. Deleted by db/migrate.sh forget, alongside the package''s ledger rows.';
comment on column plugin_data_version.version is
  'The package''s declared info.version at its last successful boot. Compared semver-style against a later build; an unparseable version means the check is skipped with a warning rather than guessed at.';

grant select, insert, update, delete on plugin_data_version to dibbler_app;

-- Deliberately NO grant to dibbler_agent (same boundary as 0112/0113/0115).

-- Existing deployments: every installed package is currently at whatever version it just started
-- with, and there is nothing older to compare against, so the table starts empty. The first boot
-- after this migration fills it. Seeding a placeholder here would invent a version nobody ran.
--
-- But the *core* ledger already records 117 files with no version association, so nothing is needed
-- there either: core is not a package and its schema moves only forward with the image.

commit;
