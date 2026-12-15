-- The migration ledger.
--
-- Why this exists: `db/migrations/` is mounted at `/docker-entrypoint-initdb.d`, so Postgres runs
-- every file in filename order exactly once, against an empty volume, and never again. Adding a
-- migration to an existing volume has always meant hand-typing a `docker exec ... psql < file`
-- command and remembering which files were already applied — the record lived in a human's head
-- and in prose in db/migrations/README.md. This table is that record, in the database.
--
-- `db/migrate.sh` owns it: `baseline` records the current files without running them (right for a
-- database that predates the ledger), `apply` runs only what is not recorded, and `status` reports
-- each file's state. Re-running `apply` is a no-op, so there is one safe command for "catch up".
--
-- checksum is the sha256 of the file as applied. It is advisory, not an enforcement gate: a
-- changed file that is already recorded warns rather than fails, because re-running an applied
-- migration is a human decision, not something a script should make on the operator's behalf.
--
-- Deliberately no RLS and no grant to dibbler_app: this is deployment bookkeeping. The app never
-- reads it, and it is not household data (principles.md §1).
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0112_applied_migrations.sql
-- Or, once db/migrate.sh exists:  db/migrate.sh apply

begin;

create table if not exists applied_migrations (
  filename    text primary key,
  checksum    text,
  applied_at  timestamptz not null default now(),
  duration_ms integer
);

comment on table applied_migrations is
  'Which db/migrations files have been applied to this database. Written by db/migrate.sh.';

commit;
