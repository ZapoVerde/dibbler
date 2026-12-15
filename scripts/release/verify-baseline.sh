#!/usr/bin/env bash
# scripts/release/verify-baseline.sh — prove a fresh install and a migration replay agree.
#
# Why this exists
# ---------------
# A release ships two ways to reach the same schema, and only one of them is exercised in normal
# development:
#
#   install   db/initdb/ — the shell steps plus 0003_install.sql, the consolidated file
#             build-baseline.sh generates. This is what a brand-new volume runs, exactly once.
#   replay    db/migrations/ — every file in filename order. This is what `db/migrate.sh apply`
#             walks on an existing volume, and what the ledger describes.
#
# If the two ever disagree, the difference is invisible until a stranger installs from scratch and
# finds a table the app expects is missing (or shaped differently). This script builds both against
# throwaway databases on ONE server, dumps both schemas, and fails if they differ. It is the check a
# release runs before the first tag, not something a deployment runs on every boot.
#
# The comparison is deliberately schema-only. Ownership, privileges and comments are excluded, as
# they are from db/schema.sql: the two paths grant to the same roles, and a privilege difference is
# what db/checks/ and the verify suites cover.
#
# Usage
#   scripts/release/verify-baseline.sh                       # prove the tree it lives in
#   scripts/release/verify-baseline.sh --tree /path/to/export
#   scripts/release/verify-baseline.sh --schema-out db/schema.sql
#   scripts/release/verify-baseline.sh --keep                # leave the scratch databases behind
#
# `--schema-out FILE` writes the INSTALL side as a review artefact, header and all. That is how a
# release tree's db/schema.sql is produced: a photograph of a fresh install, not of the deployment
# that happens to be running. It is the generic snapshot a public install is verified against.
#
# Connection (libpq variables, so this runs on a host or inside a job container)
#   PGHOST, PGPORT, PGUSER, PGPASSWORD   the server and a role with CREATEDB and CREATE on public
#   DIBBLER_BASELINE_ADMIN_DB            database to connect to for `create database` (default postgres)
#
# Packages
#   DIBBLER_PLUGINS_DIRS  comma-separated package roots whose migrations are appended after core,
#                         in that order and deduped by manifest id. Empty (the default here) means
#                         core only — the published tree. When set, 0003_install.sql must have been
#                         generated with the same roots; this script checks that it was.
#
# Exit codes: 0 equivalent, 1 a difference or a failed step, 2 usage/environment error.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TREE="$REPO_ROOT"
SCHEMA_OUT=""
COMPARE=""
KEEP=0

usage() {
  sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tree) TREE="${2:?--tree needs a directory}"; shift 2 ;;
    --schema-out) SCHEMA_OUT="${2:?--schema-out needs a file}"; shift 2 ;;
    --compare) COMPARE="${2:?--compare needs a file}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "verify-baseline: unknown argument '$1'" >&2; exit 2 ;;
  esac
done

TREE="$(cd "$TREE" && pwd)"
[ -f "$TREE/db/initdb/0003_install.sql" ] \
  || { echo "verify-baseline: $TREE/db/initdb/0003_install.sql is missing — run build-baseline.sh" >&2; exit 2; }
[ -d "$TREE/db/migrations" ] \
  || { echo "verify-baseline: $TREE/db/migrations is missing" >&2; exit 2; }
command -v psql >/dev/null || { echo "verify-baseline: psql is not on PATH" >&2; exit 2; }
command -v pg_dump >/dev/null || { echo "verify-baseline: pg_dump is not on PATH" >&2; exit 2; }

ADMIN_DB="${DIBBLER_BASELINE_ADMIN_DB:-postgres}"
SUPERUSER="$(psql -X -Atq -d "$ADMIN_DB" -c 'select current_user')" \
  || { echo "verify-baseline: cannot connect to host '${PGHOST:-local}' database '$ADMIN_DB'" >&2; exit 2; }

# Fixed-length, lowercase, and unique per run, so two sessions on one server cannot collide.
STAMP="$$_$(date +%s)"
INSTALL_DB="dibbler_baseline_install_$STAMP"
REPLAY_DB="dibbler_baseline_replay_$STAMP"

# Dummy role passwords: the shell steps would otherwise create password-less roles. The values are
# never used to connect, and the dump excludes roles and privileges, so they cannot leak.
export DIBBLER_APP_PASSWORD="${DIBBLER_APP_PASSWORD:-baseline-proof-app}"
export DIBBLER_AGENT_APP_PASSWORD="${DIBBLER_AGENT_APP_PASSWORD:-baseline-proof-agent}"
export DIBBLER_MEMBER_OPS_PASSWORD="${DIBBLER_MEMBER_OPS_PASSWORD:-baseline-proof-ops}"
export DIBBLER_FIRST_ADMIN_NAME="${DIBBLER_FIRST_ADMIN_NAME:-Baseline Proof}"
export DIBBLER_FIRST_ADMIN_EMAIL="${DIBBLER_FIRST_ADMIN_EMAIL:-}"
export DIBBLER_FIRST_ADMIN_USER_ID="${DIBBLER_FIRST_ADMIN_USER_ID:-00000000-0000-0000-0000-0000000000ff}"

cleanup() {
  if [ "$KEEP" -eq 1 ]; then
    echo "verify-baseline: --keep, left $INSTALL_DB and $REPLAY_DB in place" >&2
    return
  fi
  psql -X -q -d "$ADMIN_DB" -c "drop database if exists \"$INSTALL_DB\"" >/dev/null 2>&1 || true
  psql -X -q -d "$ADMIN_DB" -c "drop database if exists \"$REPLAY_DB\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "verify-baseline: server ${PGHOST:-local}, admin database '$ADMIN_DB', tree $TREE"
psql -X -q -v ON_ERROR_STOP=1 -d "$ADMIN_DB" -c "create database \"$INSTALL_DB\""
psql -X -q -v ON_ERROR_STOP=1 -d "$ADMIN_DB" -c "create database \"$REPLAY_DB\""

# A migration FILE. -X keeps a caller's .psqlrc out of a proof.
run_sql() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" -f "$2"
}

# A shell migration. These are written to be run by initdb's environment, so they read
# POSTGRES_USER/POSTGRES_DB and call psql themselves; point both at the scratch database.
run_sh() {
  (
    export POSTGRES_USER="$SUPERUSER" POSTGRES_DB="$1" PGDATABASE="$1"
    bash "$2"
  )
}

plugin_id_for() {
  local dir="$1" id
  id=$(grep -m1 -oE "id: '[a-z0-9_-]+'" "$dir/src/index.ts" 2>/dev/null | head -1 | sed "s/id: '//; s/'//")
  if [ -z "$id" ]; then basename "$dir"; else echo "$id"; fi
}

PLUGIN_ROOTS="${DIBBLER_PLUGINS_DIRS:-}"
IFS=',' read -r -a PLUGIN_DIRS <<< "$PLUGIN_ROOTS"

apply_install() {
  local db="$1" f
  for f in $(cd "$TREE/db/initdb" && ls -1 | LC_ALL=C sort); do
    case "$f" in
      *.sh) run_sh "$db" "$TREE/db/initdb/$f" ;;
      *.sql) run_sql "$db" "$TREE/db/initdb/$f" ;;
    esac
  done
}

apply_replay() {
  local db="$1" f dir id
  for f in $(cd "$TREE/db/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.(sql|sh)$'); do
    case "$f" in
      *.sh) run_sh "$db" "$TREE/db/migrations/$f" ;;
      *.sql) run_sql "$db" "$TREE/db/migrations/$f" ;;
    esac
  done

  # Package migrations, in the same order build-baseline.sh appends them: roots in order, dirs
  # sorted, first id wins. The install side already contains them, so a tree generated without
  # them must not be asked to replay with them.
  local -A seen=()
  for base in "${PLUGIN_DIRS[@]}"; do
    [ -n "$base" ] || continue
    [ -d "$base" ] || continue
    for dir in "$base"/*/; do
      [ -d "$dir/migrations" ] || continue
      dir="${dir%/}"
      id=$(plugin_id_for "$dir")
      [ -n "${seen[$id]:-}" ] && continue
      seen[$id]="$dir"
      if ! grep -q "^-- ===== \[$id\] " "$TREE/db/initdb/0003_install.sql"; then
        echo "verify-baseline: package '$id' has migrations but 0003_install.sql does not include it." >&2
        echo "verify-baseline: regenerate it with the same DIBBLER_PLUGINS_DIRS, or unset them." >&2
        exit 1
      fi
      for f in $(cd "$dir/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
        run_sql "$db" "$dir/migrations/$f"
      done
    done
  done
}

echo "verify-baseline: applying the install path (db/initdb) to $INSTALL_DB"
apply_install "$INSTALL_DB"
echo "verify-baseline: applying the replay path (db/migrations) to $REPLAY_DB"
apply_replay "$REPLAY_DB"

# pg_dump's object order follows creation order (OIDs), and the install consolidates every SQL file
# at one point in the stream while a replay interleaves the shell steps at their original positions.
# The schemas can be identical and the two dumps still differ by block order. Compare each block as
# a set: split on pg_dump's `-- Name: …` headers and sort them. Nothing is executed from this form.
canonicalise() {
  awk '
    function flush() {
      if (key != "") { printf "%s\n%s", key, block }
      key = ""; block = ""
    }
    /^-- Name: / { flush(); key = $0; block = ""; next }
    { if (key != "") block = block $0 "\n" }
    END { flush() }
  ' "$1" | LC_ALL=C sort
}

INSTALL_DUMP="$(mktemp)"
REPLAY_DUMP="$(mktemp)"
trap 'rm -f "$INSTALL_DUMP" "$REPLAY_DUMP" "$INSTALL_DUMP.canon" "$REPLAY_DUMP.canon" "$INSTALL_DUMP.diff" "$INSTALL_DUMP.committed" "$INSTALL_DUMP.compare"; cleanup' EXIT
pg_dump -d "$INSTALL_DB" --schema-only --no-owner --no-privileges --no-comments \
  | grep -vE '^\\(un)?restrict ' > "$INSTALL_DUMP"
pg_dump -d "$REPLAY_DB" --schema-only --no-owner --no-privileges --no-comments \
  | grep -vE '^\\(un)?restrict ' > "$REPLAY_DUMP"

canonicalise "$INSTALL_DUMP" > "$INSTALL_DUMP.canon"
canonicalise "$REPLAY_DUMP" > "$REPLAY_DUMP.canon"

TABLES="$(psql -X -Atq -d "$INSTALL_DB" -c "select count(*) from pg_tables where schemaname = 'public'")"
echo "verify-baseline: install path created $TABLES public table(s)"

if ! diff -u "$INSTALL_DUMP.canon" "$REPLAY_DUMP.canon" > "$INSTALL_DUMP.diff"; then
  echo "verify-baseline: FAIL — a fresh install and a replay disagree." >&2
  echo "verify-baseline: first 120 lines of the canonical diff:" >&2
  head -120 "$INSTALL_DUMP.diff" >&2 || true
  echo "verify-baseline: nothing was changed on the server; the scratch databases are dropped." >&2
  exit 1
fi

echo "verify-baseline: OK — the install and replay schemas are identical"

# The committed snapshot is documentation, so compare it first: canonical forms drop the version
# preamble, which keeps the check independent of the pg_dump/server minor version CI happens to run.
if [ -n "$COMPARE" ]; then
  [ -f "$COMPARE" ] || { echo "verify-baseline: --compare file $COMPARE does not exist" >&2; exit 2; }
  canonicalise "$COMPARE" > "$INSTALL_DUMP.committed"
  if ! diff -u "$INSTALL_DUMP.committed" "$INSTALL_DUMP.canon" > "$INSTALL_DUMP.compare"; then
    echo "verify-baseline: FAIL — $COMPARE does not match a fresh install." >&2
    head -120 "$INSTALL_DUMP.compare" >&2 || true
    echo "verify-baseline: regenerate it with --schema-out." >&2
    exit 1
  fi
  echo "verify-baseline: OK — $COMPARE matches a fresh install"
fi

if [ -n "$SCHEMA_OUT" ]; then
  mkdir -p "$(dirname "$SCHEMA_OUT")"
  {
    cat <<'HEADER'
-- Dibbler install schema — GENERATED, do not edit by hand.
--
-- Produced by scripts/release/verify-baseline.sh from a FRESH CORE INSTALL: the same file a new
-- volume builds through db/initdb. This is the generic schema the public release ships, not a
-- photograph of any particular deployment (scripts/schema-snapshot.sh does that, with package
-- tables included, in a private deployment tree).
--
-- Regenerate:  scripts/release/verify-baseline.sh --tree <release tree> --schema-out db/schema.sql
--
-- A non-empty diff after a migration is expected and is the point: it is the clearest possible
-- answer to "what did that migration actually change?".
HEADER
    cat "$INSTALL_DUMP"
  } > "$SCHEMA_OUT"
  echo "verify-baseline: wrote $SCHEMA_OUT ($(wc -l < "$SCHEMA_OUT") lines)"
fi
