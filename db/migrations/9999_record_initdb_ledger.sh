#!/bin/bash
# Records the migrations initdb just applied, so a fresh install starts with a correct ledger.
#
# Why this exists
# ---------------
# `db/migrations/` is mounted at /docker-entrypoint-initdb.d, so Postgres runs every file there once
# on a brand-new volume — but nothing wrote down that it had. `db/migrate.sh` therefore treats a
# fresh install as "a populated database with no ledger" and refuses to apply anything until a human
# runs `baseline`. That is a reasonable guard against replaying DDL and a poor first-run experience:
# `scripts/deploy.sh` needs `apply` to work unattended, and without a ledger it cannot tell "initdb
# did this" from "somebody wiped the ledger".
#
# Running last in filename order, this removes the ambiguity: after initdb the ledger already says
# which files ran, so `apply` means only "the files added since" — which is what it should mean.
#
# --- How the file list is obtained ---
# The directory is read from the shell, not from `pg_ls_dir`. Postgres's entrypoint *sources* .sh
# files, so `${BASH_SOURCE[0]}` is this file's own path and its directory is the mounted migrations
# directory. `pg_ls_dir` looks equivalent and is not: it lists what the *server* process can see,
# which in a container with a bind mount can differ from what the entrypoint just executed. If
# initdb ran these files, this script can read their names.
#
# Deliberately a shell script, like 0098: a `.sql` file would also be applied by hand to existing
# volumes, and this is only meaningful during initdb. It is idempotent regardless.
#
# 9999 sorts after every real migration. If a future migration is ever numbered higher, rename this
# rather than accept a file that recorded itself before it ran.

set -eo pipefail

MIGRATIONS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The initdb signal: the ledger exists but is EMPTY. That is true only during the entrypoint pass
# that created it (0112) and never again — every later run, whether `migrate.sh apply` on an
# existing deployment or a hand-apply, finds rows here.
#
# This guard matters more than it looks. Without it, running this against a live database would mark
# every core migration as applied without running it, silently papering over a genuinely missing
# migration — the one thing the ledger exists to make visible.
#
# Three separate queries rather than one CASE: Postgres resolves every table name in a statement at
# parse time, so a single expression mentioning applied_migrations fails to *compile* when the table
# is absent, before any branch can be chosen.
psql_q() { psql -tA -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -c "$1"; }

if [ "$(psql_q "select to_regclass('public.applied_migrations') is not null;")" != "t" ]; then
  echo "9999: applied_migrations is missing — 0112 has not run, nothing to record"
  exit 0
fi

if [ "$(psql_q "select exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = 'applied_migrations'
         and column_name = 'plugin_id');")" != "t" ]; then
  echo "9999: applied_migrations predates plugin_id — skipping (run db/migrate.sh apply)"
  exit 0
fi

existing=$(psql_q "select count(*) from applied_migrations;")
if [ "$existing" != "0" ]; then
  echo "9999: ledger already has $existing row(s) — not an initdb pass, doing nothing"
  exit 0
fi

# Build one INSERT carrying every filename. Filenames are quoted with psql's literal quoting to keep
# a stray apostrophe (none exist today, but migrations are user-authored text) from breaking the
# statement. Sorted, so the ledger reads the way the directory does.
values=""
count=0
while IFS= read -r filename; do
  case "$filename" in
    *.sql|*.sh) ;;
    *) continue ;;
  esac
  escaped=${filename//\'/\'\'}
  values="${values}${values:+, }('core', '${escaped}', null, 0)"
  count=$((count + 1))
done < <(ls -1 "$MIGRATIONS_DIR" | LC_ALL=C sort)

if [ "$count" -eq 0 ]; then
  echo "9999: no migration files visible in ${MIGRATIONS_DIR} — nothing to record"
  exit 0
fi

psql -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<EOSQL
insert into applied_migrations (plugin_id, filename, checksum, duration_ms)
values ${values}
on conflict (plugin_id, filename) do nothing;
EOSQL

echo "9999: recorded ${count} migration(s) as applied by initdb"
