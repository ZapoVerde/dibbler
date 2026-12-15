-- The checklist timezone column defaulted to a fixed regional zone.
--
-- That is a regional fact about one household, baked into the schema, and it leaks in every
-- direction: a fresh install announces where its owner lives before anyone has configured
-- anything, and `psql \d checklists` shows it to anyone with a read-only connection.
--
-- The application-level fallback is already UTC (orchestratorSettings.ts, DEFAULT_HOUSEHOLD_TIMEZONE)
-- and verify-timezone-defaults.mjs asserts no module outside the school adapter falls back to a
-- regional zone. The column default is the last place it survived.
--
-- Behaviour change, deliberately: a checklist inserted without an explicit timezone now means UTC
-- rather than a regional zone. Existing rows keep their stored value — DEFAULT only applies to inserts that
-- omit the column — so nothing already in the table changes meaning.
--
-- This needs a regenerated db/schema.sql in the same commit: the snapshot is `pg_dump --schema-only`,
-- which captures column defaults, and deploy.sh refuses to deploy when the two disagree.

alter table checklists
  alter column timezone set default 'UTC';
