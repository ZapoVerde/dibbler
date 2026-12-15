#!/usr/bin/env bash
# scripts/release/build-baseline.sh — consolidate db/migrations into one install file.
#
# Why
# ---
# db/migrations/ is 131 files of build history. A fresh install does not need history — it
# needs the finished schema, once. This script writes db/initdb/0003_install.sql: every .sql
# migration in apply order, followed by the applied_migrations ledger rows a full replay would
# record. A first boot runs four files instead of a hundred and thirty-one.
#
# The four shell migrations stay shell: they read passwords and the first admin from the
# container environment, so they cannot be SQL. build-baseline.sh copies them verbatim into
# db/initdb/, where initdb sorts them back into their filename positions:
#
#   0001_create_app_role.sh          (the app role — must exist before the first GRANT)
#   0002_create_agent_roles.sh        (the agent + member-ops roles, before the grants that
#                                     name them — see that file's own header)
#   0003_install.sql                 (GENERATED — the consolidated schema + seeds + ledger)
#   0042_agent_role.sh               (the agent role's grants, over tables 0003 created)
#   0098_seed_first_admin.sh         (the first member, from env)
#   0126_member_role_separation.sh   (the member-ops role's grants)
#
# 0002_create_agent_roles.sh is hand-written rather than copied: in the hundred-file stream
# the roles arrived mid-sequence, and the consolidated schema's GRANTs need them first. Its
# guards and skip-when-unset behaviour are lifted from 0042/0126, which still run later.
#
# 9999_record_initdb_ledger.sh is deliberately NOT copied: its job — recording the initdb
# ledger — is done by the ledger section at the end of install.sql, with real checksums.
#
# Both install paths stay coherent: a database built from db/initdb/ has the same ledger a
# full `db/migrate.sh apply` replay produces, so a later `apply` only ever adds what is new.
# the deployment's verify-baseline check proves that equivalence on a scratch pair of databases
# before any release ships.
#
# Generated, do not edit by hand. Regenerate after any migration change:
#   scripts/release/build-baseline.sh          write db/initdb/
#   scripts/release/build-baseline.sh --check exit 1 if db/initdb/ is stale (for a preflight)
#
# Environment
#   DIBBLER_PLUGINS_DIRS  comma-separated package roots, default "plugins,plugins-ext"
#                         (same default as db/migrate.sh — package migrations are appended
#                         after core, in the same order migrate.sh applies them). SET IT EMPTY
#                         to build a core-only file: that is what a public release tree needs,
#                         and it is why the default applies only when the variable is unset.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CORE_DIR="$REPO_ROOT/db/migrations"
INITDB_DIR="$REPO_ROOT/db/initdb"
OUT="$INITDB_DIR/0003_install.sql"

# The env-dependent migrations, in their original filename positions. Order matters: initdb
# runs the directory in name order, and the roles must precede the grants that name them.
# The GENERATED file is 0003 so it sorts after both role steps.
SHELL_MIGRATIONS=(
  0001_create_app_role.sh
  0042_agent_role.sh
  0098_seed_first_admin.sh
  0126_member_role_separation.sh
)

# Build the module root list. An EMPTY value means "no package roots" and is different from unset:
# a public release tree must be able to exclude every package without un-exporting a variable that
# some parent shell already set. `db/migrate.sh` keeps the old behaviour on purpose — a deployment
# always wants its packages.
PLUGIN_ROOTS="${DIBBLER_PLUGINS_DIRS-$REPO_ROOT/plugins,$REPO_ROOT/plugins-ext}"
IFS=',' read -r -a PLUGIN_DIRS <<< "$PLUGIN_ROOTS"

mode="write"
if [ "${1:-}" = "--check" ]; then mode="check"; fi

# Same id derivation as db/migrate.sh: the manifest id from src/index.ts, else the dir name.
plugin_id_for() {
  local dir="$1" id
  id=$(grep -m1 -oE "id: '[a-z0-9_-]+'" "$dir/src/index.ts" 2>/dev/null | head -1 | sed "s/id: '//; s/'//")
  if [ -z "$id" ]; then basename "$dir"; else echo "$id"; fi
}

# "<plugin-id>|<path>|<filename>" for every .sql migration, core first then packages by
# directory name — byte-for-byte the order db/migrate.sh apply uses (migration_entries()).
sql_entries() {
  local f dir id base
  for f in $(cd "$CORE_DIR" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
    printf 'core|%s/%s|%s\n' "$CORE_DIR" "$f" "$f"
  done
  local -A seen_ids=()
  for base in "${PLUGIN_DIRS[@]}"; do
    [ -d "$base" ] || continue
    for dir in "$base"/*/; do
      [ -d "$dir/migrations" ] || continue
      dir="${dir%/}"
      id=$(plugin_id_for "$dir")
      [ -n "${seen_ids[$id]:-}" ] && continue
      seen_ids[$id]="$dir"
      for f in $(cd "$dir/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
        printf '%s|%s/migrations/%s|%s\n' "$id" "$dir" "$f" "$f"
      done
    done
  done
}

# Every ledger row an initdb pass records: core .sql AND core .sh (including 9999, whose job
# the ledger section does), plus any package .sql.
ledger_values() {
  local f dir id base escaped
  for f in $(cd "$CORE_DIR" && ls -1 | LC_ALL=C sort | grep -E '\.(sql|sh)$'); do
    escaped=${f//\'/\'\'}
    printf "('core', '%s', '%s', 0)\n" "$escaped" "$(sha256sum "$CORE_DIR/$f" | awk '{print $1}')"
  done
  local -A seen_ids=()
  for base in "${PLUGIN_DIRS[@]}"; do
    [ -d "$base" ] || continue
    for dir in "$base"/*/; do
      [ -d "$dir/migrations" ] || continue
      dir="${dir%/}"
      id=$(plugin_id_for "$dir")
      [ -n "${seen_ids[$id]:-}" ] && continue
      seen_ids[$id]="$dir"
      for f in $(cd "$dir/migrations" && ls -1 | LC_ALL=C sort | grep -E '\.sql$'); do
        escaped=${f//\'/\'\'}
        printf "('%s', '%s', '%s', 0)\n" "$id" "$escaped" "$(sha256sum "$dir/migrations/$f" | awk '{print $1}')"
      done
    done
  done
}

emit() {
  cat <<'HDR'
-- db/initdb/0003_install.sql — GENERATED by scripts/release/build-baseline.sh. Do not edit.
--
-- One file, in apply order: every .sql migration from db/migrations (and any package
-- migrations), followed by the applied_migrations rows a full replay would record.
-- The four shell migrations run beside it in this directory, sorted back into their
-- original positions by initdb.
--
-- Empty databases only. For an existing deployment use db/migrate.sh apply.
-- Applied by the postgres entrypoint with ON_ERROR_STOP; by hand, the same way:
--   psql -v ON_ERROR_STOP=1 --username <superuser> --dbname <database> -f 0003_install.sql

-- The guard: refuse to touch anything that already has a schema.
DO $$
BEGIN
  IF to_regclass('public.users') IS NOT NULL THEN
    RAISE EXCEPTION '0003_install.sql: users already exists — this file is for empty databases. For an existing deployment run db/migrate.sh apply instead.';
  END IF;
END
$$;

HDR
  local id path name
  while IFS='|' read -r id path name; do
    printf '\n-- ===== [%s] %s =====\n\n' "$id" "$name"
    cat "$path"
    printf '\n'
  done < <(sql_entries)

  printf '\n-- ===== ledger: every migration this install supersedes =====\n\n'
  printf 'insert into applied_migrations (plugin_id, filename, checksum, duration_ms)\nvalues\n'
  local first=1 v
  while IFS= read -r v; do
    [ -n "$v" ] || continue
    if [ "$first" -eq 1 ]; then first=0; else printf ',\n'; fi
    printf '%s' "$v"
  done < <(ledger_values)
  printf '\non conflict (plugin_id, filename) do nothing;\n'
}

case "$mode" in
  write)
    mkdir -p "$INITDB_DIR"
    emit > "$OUT"
    for f in "${SHELL_MIGRATIONS[@]}"; do
      cp "$CORE_DIR/$f" "$INITDB_DIR/$f"
      chmod +x "$INITDB_DIR/$f"
    done
    echo "build-baseline: wrote $OUT ($(grep -c '^-- ===== \[' "$OUT") migration section(s), $(wc -l < "$OUT") lines)"
    echo "build-baseline: copied ${#SHELL_MIGRATIONS[@]} shell migration(s) into $INITDB_DIR"
    ;;
  check)
    stale=0
    tmp="$(mktemp)"
    trap 'rm -f "$tmp"' EXIT
    emit > "$tmp"
    if ! cmp -s "$tmp" "$OUT"; then
      echo "build-baseline: $OUT is STALE — db/migrations changed without a rebuild." >&2
      echo "build-baseline: run scripts/release/build-baseline.sh and commit the result." >&2
      stale=1
    fi
    for f in "${SHELL_MIGRATIONS[@]}"; do
      if ! cmp -s "$CORE_DIR/$f" "$INITDB_DIR/$f"; then
        echo "build-baseline: db/initdb/$f has drifted from db/migrations/$f." >&2
        stale=1
      fi
    done
    [ "$stale" -eq 0 ] && echo "build-baseline: db/initdb/ is current"
    exit "$stale"
    ;;
esac
