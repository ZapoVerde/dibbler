#!/usr/bin/env bash
# Dibbler/scripts/schema-snapshot.sh — write the live schema to db/schema.sql
#
# Why this exists
# ---------------
# `db/migrations/` records how the schema was BUILT; it is a recipe book with 113 entries, a known
# duplicated 0060 prefix, and it can only be replayed against an empty volume. Answering "what
# shape is the database in right now?" meant reading all of it.
#
# This script answers that directly: it dumps the schema of the running database to a single file
# and, when asked, records the commit. `db/schema.sql` is a PHOTOGRAPH, not a source of truth —
# nothing reads it at runtime. It exists so a human (or an agent session) can see the current shape
# in one place, and so a schema change shows up in a diff.
#
# The snapshot deliberately excludes data, ownership, privileges and comments: `--schema-only
# --no-owner --no-privileges --no-comments` keeps two consecutive runs byte-identical when nothing
# changed, which is what makes a non-empty diff meaningful in review.
#
# Usage
#   scripts/schema-snapshot.sh            write db/schema.sql
#   scripts/schema-snapshot.sh --check    exit 1 if db/schema.sql is stale (for a deploy preflight)
#
# Environment (all optional, matching docker-compose.yml)
#   DIBBLER_PG_CONTAINER   default dibbler-postgres
#   DIBBLER_PG_SUPERUSER   default dibbler_admin
#   DIBBLER_PG_DATABASE    default dibbler
set -euo pipefail

CONTAINER="${DIBBLER_PG_CONTAINER:-dibbler-postgres}"
SUPERUSER="${DIBBLER_PG_SUPERUSER:-dibbler_admin}"
DATABASE="${DIBBLER_PG_DATABASE:-dibbler}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$REPO_ROOT/db/schema.sql"

mode="write"
if [ "${1:-}" = "--check" ]; then mode="check"; fi

if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" != "true" ]; then
  echo "schema-snapshot: container '$CONTAINER' is not running" >&2
  exit 1
fi

HEADER='-- Dibbler live schema snapshot — GENERATED, do not edit by hand.
--
-- Produced by scripts/schema-snapshot.sh from the running database (`pg_dump --schema-only`).
-- This is a PHOTOGRAPH of the current shape, not the build history: db/migrations/ is what builds
-- a database, this file is what the database looks like once built. Nothing reads it at runtime.
--
-- Regenerate:  scripts/schema-snapshot.sh
--
-- A non-empty diff here after a migration is expected and is the point: it is the clearest possible
-- answer to "what did that migration actually change?".
'

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

{
  printf '%s\n' "$HEADER"
  # pg_dump 16.14 wraps its output in \restrict/\unrestrict with a RANDOM token on every run. Left
  # in, two consecutive snapshots of an unchanged schema never compare equal, which defeats --check
  # and turns every regeneration into a spurious diff. They are psql meta-commands with no bearing
  # on the schema, so drop them.
  docker exec "$CONTAINER" pg_dump -U "$SUPERUSER" -d "$DATABASE" \
    --schema-only --no-owner --no-privileges --no-comments \
    | grep -vE '^\\(un)?restrict '
} > "$tmp"

if [ "$mode" = "check" ]; then
  if cmp -s "$tmp" "$OUT"; then
    echo "schema-snapshot: db/schema.sql is current"
    exit 0
  fi
  echo "schema-snapshot: db/schema.sql is STALE — the live schema differs from the snapshot." >&2
  echo "schema-snapshot: run scripts/schema-snapshot.sh and commit the result." >&2
  diff -u "$OUT" "$tmp" | head -60 >&2 || true
  exit 1
fi

mv "$tmp" "$OUT"
trap - EXIT
echo "schema-snapshot: wrote $OUT ($(wc -l < "$OUT") lines)"
