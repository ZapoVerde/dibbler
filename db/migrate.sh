#!/usr/bin/env bash
# Dibbler/db/migrate.sh — the migration ledger.
#
# Why this exists
# ---------------
# `db/migrations/` is mounted at `/docker-entrypoint-initdb.d`, so Postgres runs every file in
# filename order ONCE, on a brand-new empty volume, and never again. Before this script, applying a
# newly added migration to an existing volume meant hand-typing a `docker exec ... psql < file`
# command and remembering in your head which files had already run. The database held no record of
# what had been applied.
#
# This script keeps that record. `applied_migrations` lists every file that has been applied, with
# a checksum and a duration. `apply` walks the migration directories in order, skips what is
# recorded, applies the rest, and records each one. Re-running is a no-op, so "are my migrations up
# to date?" and "apply them" are the same safe command.
#
# Everything is fed to `docker exec` on STDIN from the repo's own files, so there is never a
# question of which copy was applied.
#
# --- Per-package migrations (docs/modularity.md §6.1) ---
# A package may carry `<root>/<dir>/migrations/*.sql`. Those are discovered here, after every core
# file, and recorded against the package's manifest id. Ordering is load-bearing: a package table may
# reference `users`, which is core, so core must be current first. The roots are the same two the
# orchestrator scans: `plugins/` (host-owned) and `plugins-ext/` (drop-in checkouts).
#
# Package migrations run whether or not the package is ENABLED. Disabling keeps the data, so its
# schema has to keep moving — a table that stops being migrated while its rows stay put rots into one
# that cannot be safely re-enabled. Only `forget` (the purge half) removes a package's ledger rows.
#
# They run as the superuser, and they have to: dibbler_app has no CREATE on schema public. That is
# also why migrations are a deploy step rather than something the orchestrator does at boot — giving
# the app role DDL rights would let any package reshape the schema at runtime.
#
# Usage
#   db/migrate.sh status              list every migration file and whether it is applied
#   db/migrate.sh apply               apply everything not yet recorded (safe to re-run)
#   db/migrate.sh baseline            record every current file as applied WITHOUT running it
#   db/migrate.sh apply --force       apply even when the ledger is empty on a populated database
#   db/migrate.sh forget <plugin-id>  delete a package's ledger rows so a reinstall re-runs them
#
# Typical use
#   Fresh install (initdb already ran every file):   db/migrate.sh baseline
#   Existing deployment, first time on this script:   db/migrate.sh baseline
#   After adding a new migration file:                db/migrate.sh apply
#
# Environment (all optional, matching docker-compose.yml)
#   DIBBLER_PG_CONTAINER   default dibbler-postgres
#   DIBBLER_PG_SUPERUSER   default dibbler_admin   (DDL needs the table owner, not dibbler_app)
#   DIBBLER_PG_DATABASE    default dibbler
#   DIBBLER_PLUGINS_DIRS   default "$REPO_ROOT/plugins,$REPO_ROOT/plugins-ext"
#
# Exit codes: 0 success, 1 usage/environment error, 2 a migration failed (nothing after it runs).
set -euo pipefail

CONTAINER="${DIBBLER_PG_CONTAINER:-dibbler-postgres}"
SUPERUSER="${DIBBLER_PG_SUPERUSER:-dibbler_admin}"
DATABASE="${DIBBLER_PG_DATABASE:-dibbler}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATIONS_DIR="$REPO_ROOT/db/migrations"
# Same roots as the orchestrator (`DIBBLER_PLUGINS_DIRS`, comma-separated). `plugins-ext/` is the
# drop-in tree: a package checked out in its own repo and symlinked in. Migrations run for a package
# whether it is enabled or not, and the ledger keys on the manifest id, so one id must have one root.
PLUGINS_ROOTS="${DIBBLER_PLUGINS_DIRS:-$REPO_ROOT/plugins,$REPO_ROOT/plugins-ext}"
IFS=',' read -r -a PLUGIN_DIRS <<< "$PLUGINS_ROOTS"
CORE_ID="core"

die() { echo "migrate: $*" >&2; exit 1; }

# A one-shot query. `</dev/null` is deliberate: this must never be fed from a caller's stdin.
psql_query() {
  docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d "$DATABASE" "$@" </dev/null
}

# A migration FILE, fed on stdin. This is a separate function specifically so it does NOT inherit
# the `</dev/null` above — an earlier version shared one function, and the appended redirect
# silently discarded the file, ran psql against nothing, saw exit 0, and recorded the migration as
# applied without applying it. Every migration containing `begin;` was skipped that way.
# ON_ERROR_STOP makes a failure exit non-zero, which is what stops us recording a partial file.
psql_file() {
  docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d "$DATABASE" < "$1"
}

require_container() {
  docker inspect "$CONTAINER" >/dev/null 2>&1 || die "container '$CONTAINER' not found (set DIBBLER_PG_CONTAINER)"
  [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = "true" ] \
    || die "container '$CONTAINER' is not running"
}

# The ledger table itself, and its shape.
#
# `create table if not exists` means this script works before migration 0112 has been applied — it is
# what makes applying 0112 possible — and is harmless afterwards.
#
# The column-and-key upgrade duplicates db/migrations/0116 on purpose: this script has to write to
# the ledger before it has applied 0116, so it cannot rely on 0116 having run. Both copies are
# idempotent, and the DO block makes the key swap a no-op on a database already in the new shape.
ensure_ledger() {
  psql_query -c "create table if not exists applied_migrations (
    plugin_id   text not null default '$CORE_ID',
    filename    text not null,
    checksum    text,
    applied_at  timestamptz not null default now(),
    duration_ms integer,
    primary key (plugin_id, filename)
  );" >/dev/null

  psql_query -c "alter table applied_migrations add column if not exists plugin_id text not null default '$CORE_ID';" >/dev/null

  psql_query -c "
    do \$\$
    begin
      if exists (
        select 1 from pg_constraint
         where conrelid = 'applied_migrations'::regclass
           and contype = 'p'
           and pg_get_constraintdef(oid) not like '%plugin_id%'
      ) then
        alter table applied_migrations drop constraint applied_migrations_pkey;
        alter table applied_migrations add constraint applied_migrations_pkey primary key (plugin_id, filename);
      end if;
    end \$\$;" >/dev/null
}

# A package's manifest id, which is NOT always its directory name — a drop-in can be linked under a
# friendly name, and a merged package keeps the id it declares. Read from the source rather than
# remembered here, so the two cannot drift: a hand-maintained alias map would be one more closed
# vocabulary to forget to update.
plugin_id_for() {
  local dir="$1" id
  id=$(grep -m1 -oE "id: '[a-z0-9_-]+'" "$dir/src/index.ts" 2>/dev/null | head -1 | sed "s/id: '//; s/'//")
  if [ -z "$id" ]; then
    echo "migrate: warning: no manifest id found in $dir/src/index.ts — using the directory name" >&2
    basename "$dir"
    return
  fi
  echo "$id"
}

# Every migration as "<plugin-id>|<absolute path>|<display name>", core first then packages by
# directory name, each group in filename order. `ls | sort` keeps the two 0060-prefixed core files
# both real and both applied; the ledger keys on the full filename, so a duplicate prefix is not a
# hazard.
migration_entries() {
  local f dir id base
  for f in $(cd "$MIGRATIONS_DIR" && ls -1 | LC_ALL=C sort | grep -E '\.(sql|sh)$'); do
    printf '%s|%s|%s\n' "$CORE_ID" "$MIGRATIONS_DIR/$f" "$f"
  done

  # First root wins, matching the loader: the ledger has one row per (id, filename), so a package
  # found twice would otherwise have its second copy silently skipped.
  local -A seen_ids=()
  for base in "${PLUGIN_DIRS[@]}"; do
    [ -d "$base" ] || continue
    for dir in "$base"/*/; do
      [ -d "$dir/migrations" ] || continue
      # The glob yields a trailing slash; strip it so paths are not printed with a double slash.
      dir="${dir%/}"
      id=$(plugin_id_for "$dir")
      if [ -n "${seen_ids[$id]:-}" ]; then
        echo "migrate: warning: package '$id' already supplied by ${seen_ids[$id]}; skipping $dir" >&2
        continue
      fi
      seen_ids[$id]="$dir"
      for f in $(cd "$dir/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
        printf '%s|%s|%s\n' "$id" "$dir/migrations/$f" "$f"
      done
    done
  done
}

# One round trip for the whole ledger, then membership tests in bash. A hundred-plus files would
# otherwise mean a hundred-plus docker execs; this is one.
load_applied() {
  APPLIED_LIST=$(psql_query -tAc "select plugin_id || '|' || filename from applied_migrations;")
}

was_applied() {
  [ -n "$APPLIED_LIST" ] && grep -Fxq "$1|$2" <<<"$APPLIED_LIST"
}

recorded_checksum() {
  psql_query -tAc "select coalesce(checksum, '') from applied_migrations where plugin_id = '$1' and filename = '$2';"
}

record() {
  local plugin_id="$1" filename="$2" checksum="$3" duration_ms="$4"
  psql_query -c "insert into applied_migrations (plugin_id, filename, checksum, duration_ms)
               values ('$plugin_id', '$filename', '$checksum', $duration_ms)
               on conflict (plugin_id, filename) do nothing;" >/dev/null
}

checksum_of() { sha256sum "$1" | awk '{print $1}'; }

apply_one() {
  local plugin_id="$1" path="$2" filename="$3"
  local started ended checksum
  started=$(date +%s%3N)

  echo "  applying [$plugin_id] $filename"
  if [ "${path##*.}" = "sh" ]; then
    # Shell migrations read the container's own env (POSTGRES_USER, DIBBLER_APP_PASSWORD,
    # DIBBLER_FIRST_ADMIN_*) and are all written to be safe to re-run.
    docker exec -i "$CONTAINER" bash -s < "$path" >/dev/null
  elif grep -qiE '^[[:space:]]*(begin|start transaction)[[:space:]]*;' "$path"; then
    # The file owns its transaction; feed it as-is so its own BEGIN/COMMIT intent is honoured.
    psql_file "$path" >/dev/null
  else
    # -1 (--single-transaction) wraps the whole file: a failure halfway rolls back instead of
    # leaving orphaned tables that would break the retry.
    docker exec -i "$CONTAINER" psql -q -1 -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d "$DATABASE" \
      < "$path" >/dev/null
  fi

  ended=$(date +%s%3N)
  checksum=$(checksum_of "$path")
  record "$plugin_id" "$filename" "$checksum" "$((ended - started))"
}

cmd_status() {
  require_container
  ensure_ledger
  load_applied
  local applied=0 pending=0 plugin_id path filename

  printf '%-14s %-54s %s\n' 'OWNER' 'MIGRATION' 'STATE'
  while IFS='|' read -r plugin_id path filename; do
    if was_applied "$plugin_id" "$filename"; then
      printf '%-14s %-54s applied\n' "$plugin_id" "$filename"
      applied=$((applied + 1))
    else
      printf '%-14s %-54s PENDING\n' "$plugin_id" "$filename"
      pending=$((pending + 1))
    fi
  done < <(migration_entries)

  echo
  echo "$applied applied, $pending pending"
  if [ -z "$APPLIED_LIST" ] && [ "$(psql_query -tAc "select count(*) from information_schema.tables where table_schema='public' and table_name='users';")" = "1" ]; then
    echo
    echo "note: this database already has tables but no ledger. If its migrations are in place,"
    echo "      run 'db/migrate.sh baseline' once so the ledger matches reality."
  fi
}

cmd_apply() {
  require_container
  ensure_ledger

  local force=false
  [ "${1:-}" = "--force" ] && force=true

  # Safety rail: an empty ledger against a database that already has tables is the signature of a
  # deployment predating this script (or of a fresh install whose initdb run predates it). Applying
  # everything there would try to re-create every table. Refuse, and point at `baseline`.
  local recorded users_exists
  recorded=$(psql_query -tAc "select count(*) from applied_migrations;")
  users_exists=$(psql_query -tAc "select count(*) from information_schema.tables \
    where table_schema = 'public' and table_name = 'users';")
  if [ "$recorded" = "0" ] && [ "$users_exists" = "1" ] && [ "$force" != "true" ]; then
    echo "migrate: this database already has tables but no migration ledger." >&2
    echo "migrate: if its migrations are already in place, run:  db/migrate.sh baseline" >&2
    echo "migrate: to apply anyway regardless, re-run with:      db/migrate.sh apply --force" >&2
    exit 1
  fi

  load_applied
  local applied_count=0 plugin_id path filename
  while IFS='|' read -r plugin_id path filename; do
    if was_applied "$plugin_id" "$filename"; then
      # A changed file that is already recorded is a real hazard: the database reflects the old
      # content. Warn rather than fail — re-running an applied migration is a human decision.
      local recorded_sum
      recorded_sum=$(recorded_checksum "$plugin_id" "$filename")
      if [ -n "$recorded_sum" ] && [ "$recorded_sum" != "$(checksum_of "$path")" ]; then
        echo "  warning: [$plugin_id] $filename changed after it was applied (checksum differs)" >&2
      fi
      continue
    fi
    apply_one "$plugin_id" "$path" "$filename"
    applied_count=$((applied_count + 1))
  done < <(migration_entries)

  if [ "$applied_count" -eq 0 ]; then
    echo "migrate: nothing to do — every migration is already recorded."
  else
    echo "migrate: applied $applied_count migration(s)."
  fi
}

cmd_baseline() {
  require_container
  ensure_ledger
  load_applied

  # An optional cutoff: `baseline <filename>` records everything up to and
  # including that file, then `apply` runs only what came after it. That is exactly the case of an
  # existing deployment adopting the ledger for the first time — the prefix is already applied, the
  # tail is not. With no argument every current file is recorded, which is right for a brand-new
  # install whose initdb run already executed them all.
  local cutoff="${1:-}" plugin_id path filename count=0
  local -a entries=()
  mapfile -t entries < <(migration_entries)

  if [ -n "$cutoff" ] && ! printf '%s\n' "${entries[@]}" | grep -Fq "|$cutoff"; then
    die "baseline: '$cutoff' is not a migration file (names must match exactly)"
  fi

  for entry in "${entries[@]}"; do
    IFS='|' read -r plugin_id path filename <<<"$entry"
    if ! was_applied "$plugin_id" "$filename"; then
      record "$plugin_id" "$filename" "$(checksum_of "$path")" 0
      count=$((count + 1))
    fi
    [ "$filename" = "$cutoff" ] && break
  done
  echo "migrate: recorded $count migration(s) as applied without running them."
  [ -n "$cutoff" ] && echo "migrate: stopped at '$cutoff'; anything after it is still pending for 'apply'."
  return 0
}

# The purge half of the lifecycle (docs/modularity.md §11). A package's files are gone, its data is
# deliberately kept, and its ledger rows stay until this is run — which is WHY reinstalling works
# without re-running migrations against populated tables. Forget them and a reinstall re-runs its
# migrations against an empty database.
cmd_forget() {
  local plugin_id="${1:-}"
  [ -n "$plugin_id" ] || die "usage: $(basename "$0") forget <plugin-id>"
  [ "$plugin_id" != "$CORE_ID" ] || die "refusing to forget core's migrations"
  require_container
  ensure_ledger

  local count
  count=$(psql_query -tAc "select count(*) from applied_migrations where plugin_id = '$plugin_id';")
  if [ "$count" = "0" ]; then
    echo "migrate: no ledger rows for '$plugin_id' — nothing to forget."
    return 0
  fi
  psql_query -c "delete from applied_migrations where plugin_id = '$plugin_id';" >/dev/null

  # The recorded data version is part of the same forgetting. Leave it and a reinstall of an older
  # build would be refused by the downgrade check against data that no longer exists — a refusal
  # with no way out, which is exactly what the purge path is supposed to avoid.
  local versions_forgotten=0
  if [ "$(psql_query -tAc "select to_regclass('public.plugin_data_version') is not null;")" = "t" ]; then
    versions_forgotten=$(psql_query -tAc "select count(*) from plugin_data_version where plugin_id = '$plugin_id';")
    psql_query -c "delete from plugin_data_version where plugin_id = '$plugin_id';" >/dev/null
  fi

  echo "migrate: forgot $count migration(s) for '$plugin_id'. A reinstall will re-run them."
  if [ "$versions_forgotten" != "0" ]; then
    echo "migrate: also cleared its recorded data version, so an older build can be installed again."
  fi
  echo "migrate: this only touches bookkeeping — the package's data is untouched until it is purged."
}

case "${1:-}" in
  status)   cmd_status ;;
  apply)    shift; cmd_apply "${1:-}" ;;
  baseline) shift; cmd_baseline "${1:-}" ;;
  forget)   shift; cmd_forget "${1:-}" ;;
  *)
    echo "usage: $(basename "$0") status | apply [--force] | baseline [last-applied-filename] | forget <plugin-id>" >&2
    exit 1
    ;;
esac
