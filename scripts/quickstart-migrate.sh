#!/usr/bin/env bash
# Apply migrations that have not yet been recorded, for the quickstart compose stack.
#
# Runs inside the one-shot `migrate` service with direct libpq access to the postgres service.
# Mirrors db/migrate.sh's ordering and ledger semantics without needing `docker exec`.
set -euo pipefail

CORE_DIR="${DIBBLER_QUICKSTART_DB_DIR:-/db}/migrations"
DATABASE="${DIBBLER_PG_DATABASE:-${PGDATABASE:-dibbler}}"
PLUGIN_ROOTS="${DIBBLER_QUICKSTART_PLUGIN_ROOTS:-/plugins,/plugins-ext}"
IFS=',' read -r -a PLUGIN_DIRS <<< "$PLUGIN_ROOTS"

psql_q() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$DATABASE" "$@"
}

psql_q -c "create table if not exists applied_migrations (
  plugin_id   text not null default 'core',
  filename    text not null,
  checksum    text,
  applied_at  timestamptz not null default now(),
  duration_ms integer,
  primary key (plugin_id, filename)
);" >/dev/null

APPLIED="$(psql -X -Atq -d "$DATABASE" -c "select plugin_id || '|' || filename from applied_migrations;")"
was_applied() {
  [ -n "$APPLIED" ] && grep -Fxq "$1|$2" <<< "$APPLIED"
}

plugin_id_for() {
  local dir="$1" id
  id=$(grep -m1 -oE "id: '[a-z0-9_-]+'" "$dir/src/index.ts" 2>/dev/null | head -1 | sed "s/id: '//; s/'//")
  if [ -z "$id" ]; then basename "$dir"; else echo "$id"; fi
}

apply_one() {
  local plugin_id="$1" path="$2" filename="$3"
  local started ended checksum duration_ms

  if was_applied "$plugin_id" "$filename"; then
    return 0
  fi

  echo "migrate: applying [$plugin_id] $filename"
  started=$(date +%s%3N)
  if [ "${path##*.}" = "sh" ]; then
    (
      export POSTGRES_USER="${PGUSER:-dibbler_admin}"
      export POSTGRES_DB="$DATABASE" PGDATABASE="$DATABASE"
      bash "$path"
    ) >/dev/null
  elif grep -qiE '^[[:space:]]*(begin|start transaction)[[:space:]]*;' "$path"; then
    psql -X -q -v ON_ERROR_STOP=1 -d "$DATABASE" -f "$path" >/dev/null
  else
    psql -X -q -1 -v ON_ERROR_STOP=1 -d "$DATABASE" -f "$path" >/dev/null
  fi
  ended=$(date +%s%3N)
  checksum=$(sha256sum "$path" | awk '{print $1}')
  duration_ms=$((ended - started))
  psql_q -c "insert into applied_migrations (plugin_id, filename, checksum, duration_ms)
             values ('$plugin_id', '$filename', '$checksum', $duration_ms)
             on conflict (plugin_id, filename) do nothing;" >/dev/null
  APPLIED="${APPLIED}"$'\n'"$plugin_id|$filename"
}

applied_count=0

# Core migrations first: .sql and .sh in filename order.
for f in $(cd "$CORE_DIR" && ls -1 | LC_ALL=C sort | grep -E '\.(sql|sh)$'); do
  if ! was_applied "core" "$f"; then
    apply_one "core" "$CORE_DIR/$f" "$f"
    applied_count=$((applied_count + 1))
  fi
done

# Then package migrations by root, directory order, first id wins.
declare -A seen_ids=()
for base in "${PLUGIN_DIRS[@]}"; do
  [ -d "$base" ] || continue
  for dir in "$base"/*/; do
    [ -d "$dir/migrations" ] || continue
    dir="${dir%/}"
    id=$(plugin_id_for "$dir")
    if [ -n "${seen_ids[$id]:-}" ]; then continue; fi
    seen_ids[$id]="$dir"
    for f in $(cd "$dir/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
      if ! was_applied "$id" "$f"; then
        apply_one "$id" "$dir/migrations/$f" "$f"
        applied_count=$((applied_count + 1))
      fi
    done
  done
done

echo "migrate: $applied_count migration(s) applied; schema is up to date"
