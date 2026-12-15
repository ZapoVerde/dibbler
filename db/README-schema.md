# How the database works, in plain language

Written for whoever owns Dibbler rather than whoever writes its SQL. Four facts, then the commands.

## 1. The tables are the truth

Everything Dibbler knows lives in Postgres tables. Notes, lists, recipes, calendar events, chats,
settings, encrypted credentials — all of it. That is `principles.md` §1: the relational store is
the canonical record, and anything else (a Notion mirror, a cached view, a rendered chart) can be
rebuilt from it.

The running database is ~116 MB and self-contained. It is the asset.

## 2. Migrations are the recipe, not the machine

`db/migrations/` is a numbered list of files that **build** the schema. Think of it as a recipe
book: 115 steps, in order, each adding or adjusting tables.

What they are *not*: they do nothing at runtime. Once the tables exist, the migration files sit
there unread. They are consulted in exactly two situations:

- **A brand-new, empty volume.** The Postgres container runs every file once on first boot, in
  filename order, and never again.
- **A human or agent catching up an existing database** after a new file is added.

Replaying all 112 pre-ledger files against an empty database reproduces the live schema exactly —
89 Dibbler tables, 83 row-level security policies, 959 constraints. That was verified before the
ledger existed, so "can we rebuild from scratch?" is yes.

### A release proves both paths agree

There are two ways to build the schema, and a release has to ship both correct:

- `db/initdb/0003_install.sql` — the generated file a **new volume** runs once. It is every core
  migration consolidated, plus the ledger rows, produced by `scripts/release/build-baseline.sh`.
- `db/migrations/` — every file in filename order, which is what `db/migrate.sh apply` walks on an
  existing volume.

`scripts/release/verify-baseline.sh` builds both against scratch databases on one server and fails
if their schemas differ. It caught a real ordering bug: the shell migration `0042_agent_role.sh`
runs *after* the consolidated file on a fresh install (so it saw a table already renamed by 0157)
but *before* that rename in a replay. The grant now looks up whichever name exists, so both orders
work. Run the proof before a release, not on a deployment.

A public release export regenerates `db/initdb/` with no package migrations. The exported tree
carries a *generic* `db/schema.sql`, generated from a fresh core install; the copy in a deployment
tree remains the live snapshot `scripts/schema-snapshot.sh` maintains.

## 3. Backups are the safety net, not migrations

If the server died tonight, the answer is **restore last night's `pg_dump`**, not replay 115
migrations. The `backup/` sidecar already does this: nightly encrypted dump + documents + secrets,
pushed offsite.

That means migrations only really matter for one scenario — *a clean install with no data*. They are
for strangers and fresh volumes. Your own data is protected by the backup.

## 4. The ledger is the bookkeeping

The one thing that made this feel unmanageable: nothing recorded which files had already run. The
record lived in a README and in your head.

`applied_migrations` fixes that. It is a single table listing every file that has been applied, with
a checksum and a duration. `db/migrate.sh` keeps it.

---

# The commands

Run these from the repo root. They talk to the running Postgres container through `docker exec`;
nothing is copied or cached.

```bash
db/migrate.sh status
```
Lists every migration file as `applied` or `PENDING`. This is the answer to "am I up to date?"

```bash
db/migrate.sh apply
```
Applies only the pending files, in order, and records each one. **Safe to run repeatedly**: a second
run says "nothing to do". If a file fails, it stops and does not record it.

```bash
db/migrate.sh baseline <filename-of-last-applied-migration>
```
Adoption step, used **once** on an existing database. It records everything up to and including that
file as already applied *without running it* — because it already is. Then `apply` picks up the tail.

```bash
db/migrate.sh baseline
```
With no filename: records every current file as applied. Right after a brand-new install whose first
boot already ran them all.

Safety rail: `apply` **refuses** to run against a populated database with an empty ledger, because
that is the signature of a deployment that predates the ledger and would try to re-create every
table. `apply --force` overrides if you are certain.

A file edited *after* it was applied produces a warning, not a failure. Re-running an applied
migration changes a live database, and that is a decision for a person, not a script.

# `db/schema.sql` — the photograph

`scripts/schema-snapshot.sh` dumps the current schema into one file.

```bash
scripts/schema-snapshot.sh          # regenerate
scripts/schema-snapshot.sh --check  # exit 1 if the file is stale
```

This is **not** a build input; nothing reads it at runtime. It exists so that:

- "What shape is the database right now?" is one file, not 115.
- A schema change shows up as a readable diff in review.

Regenerate it after applying a migration. the deployment's migration-state check will tell you
if it has gone stale.

# The key registry — why a new setting is no longer painful

This was the one real seam blocking "staple on a domain without touching core".

Four places used to hold a hardcoded list of every valid name: settings, household credentials,
per-member credentials, and per-member integration settings. Adding a domain setting meant editing a
*core* migration and restating the whole list — which is why those lists were rewritten 15 and 12
times.

Migration 0113 moves the authority into four small tables (`setting_keys`, `credential_names`,
`user_credential_names`, `user_integration_setting_keys`) and points the constrained tables at them
by **foreign key**. The protection is unchanged — a typo is still rejected by the database — but a
plugin now declares the names it owns on its own `info`, and the orchestrator registers them at load.

So: adding a setting is a line in the plugin's own `index.ts`. Adding a *table* still needs a
migration. That distinction is the whole point.

# What to verify after touching any of this

```bash
npm run verify                              # every local check, no stack needed
verify-migration-state.sh   # ledger, registry, snapshot vs the live database
verify-cold-start.sh        # a brand-new install still works end to end
```

All three currently pass.
