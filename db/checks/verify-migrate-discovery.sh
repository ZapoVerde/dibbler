#!/usr/bin/env bash
# Proves db/migrate.sh's per-package discovery without touching a database.
#
# The parts worth testing are the ones that are pure text processing and therefore silently wrong:
#
#   - a package's manifest id, not its directory name (asserted with a fixture, since no shipped
#     package currently lives in a directory named differently from its id)
#   - ordering: every core file before any package file, because a package table may reference users
#   - the entry encoding, since the loop reads "<plugin-id>|<path>|<name>" and a stray | in a path
#     would mis-split rather than fail loudly
#
# It runs the real script's functions by sourcing it with the docker calls stubbed out, so the thing
# under test is the shipped file rather than a copy.
#
# Run: db/checks/verify-migrate-discovery.sh   (from the repo root; no database needed)

set -uo pipefail

REAL_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$REAL_ROOT"
SCRIPT="$REAL_ROOT/db/migrate.sh"

failures=0
checks=0

assert() {
  checks=$((checks + 1))
  if [ "$1" = "1" ]; then
    echo "ok: $2"
  else
    echo "not ok: $2"
    failures=$((failures + 1))
  fi
}

# Source the script with its `case` dispatch disabled, so the functions are defined and nothing runs.
# `set -e` is scoped out for the source because the script itself does not expect a caller's errexit.
STUB_DIR=$(mktemp -d)
cleanup() { rm -rf "$STUB_DIR"; }
trap cleanup EXIT

# `docker` must not be reachable: any call during this test is a bug in discovery, not a database
# interaction, and failing loudly is better than hanging on a container that is not there.
mkdir -p "$STUB_DIR/bin"
cat > "$STUB_DIR/bin/docker" <<'EOSH'
#!/usr/bin/env bash
echo "docker should not be called during discovery verification: $*" >&2
exit 1
EOSH
chmod +x "$STUB_DIR/bin/docker"
export PATH="$STUB_DIR/bin:$PATH"

# Source only the function definitions, stopping at the dispatch block: sourcing the whole file
# would execute one of its arms.
# shellcheck disable=SC1090
source <(sed '/^case "\${1:-}" in/,$d' "$SCRIPT")

# Sourcing re-derives REPO_ROOT from BASH_SOURCE, which under `source <(...)` is a pipe path. Put the
# real repository back, and re-point the two directories derived from it.
REPO_ROOT="$REAL_ROOT"
MIGRATIONS_DIR="$REAL_ROOT/db/migrations"
PLUGINS_DIR="$REAL_ROOT/plugins"

# --- 1. a package's manifest id is used, not its directory name -------------------------------
{
  # This used to point at plugins/irc, whose manifest id was `library`. Migration 0120 absorbed that
  # package into plugins/books, and every shipped package now lives in a directory named after its
  # id — so the property is asserted with a fixture rather than by naming a package that no longer
  # exists. A fake package is created under the test's own temp dir, never in the repository.
  fixture="$STUB_DIR/dirname-not-id"
  mkdir -p "$fixture/src"
  printf "export const info = {\n  id: 'library',\n};\n" > "$fixture/src/index.ts"
  got=$(plugin_id_for "$fixture")
  [ "$got" = "library" ] && assert 1 "a package resolves to its manifest id, not its directory name" \
                         || assert 0 "a package resolves to its manifest id, not its directory name (got '$got')"

  # The other half of the same derivation: with no manifest to read, the directory name is the
  # documented fallback rather than an empty or partial id.
  mkdir -p "$STUB_DIR/dirname-not-id-no-manifest"
  got=$(plugin_id_for "$STUB_DIR/dirname-not-id-no-manifest")
  [ "$got" = "dirname-not-id-no-manifest" ] && assert 1 "a package without a readable manifest id falls back to its directory name" \
                                            || assert 0 "a package without a readable manifest id falls back to its directory name (got '$got')"
}

# --- 2. ordinary packages resolve to their own name --------------------------------------------
{
  got=$(plugin_id_for "$REPO_ROOT/plugins/lists")
  [ "$got" = "lists" ] && assert 1 "plugins/lists resolves to 'lists'" \
                       || assert 0 "plugins/lists resolves to 'lists' (got '$got')"
}

# --- 3. core comes first, and only once --------------------------------------------------------
{
  mapfile -t entries < <(migration_entries)
  total=${#entries[@]}
  [ "$total" -gt 100 ] && assert 1 "the core stream is discovered ($total entries)" \
                       || assert 0 "the core stream is discovered (got $total entries)"

  first_plugin_line=""
  core_after_plugin=0
  for i in "${!entries[@]}"; do
    owner=${entries[$i]%%|*}
    if [ "$owner" != "core" ] && [ -z "$first_plugin_line" ]; then first_plugin_line=$i; fi
    if [ -n "$first_plugin_line" ] && [ "$owner" = "core" ]; then core_after_plugin=$((core_after_plugin + 1)); fi
  done
  [ "$core_after_plugin" = "0" ] && assert 1 "every core migration precedes every package migration" \
                                 || assert 0 "every core migration precedes every package migration ($core_after_plugin core entries came after a package one)"
}

# --- 4. filenames are intact and each entry has exactly three fields --------------------------
{
  bad_fields=0
  bad_name=0
  while IFS= read -r entry; do
    fields=$(awk -F'|' '{print NF}' <<<"$entry")
    [ "$fields" = "3" ] || bad_fields=$((bad_fields + 1))
    name=${entry##*|}
    [[ "$name" =~ \.(sql|sh)$ ]] || bad_name=$((bad_name + 1))
  done < <(migration_entries)

  [ "$bad_fields" = "0" ] && assert 1 "every entry has exactly plugin-id, path and filename" \
                          || assert 0 "every entry has exactly plugin-id, path and filename ($bad_fields malformed)"
  [ "$bad_name" = "0" ] && assert 1 "every entry names a .sql or .sh file" \
                        || assert 0 "every entry names a .sql or .sh file ($bad_name malformed)"
}

# --- 5. the two 0060-prefixed core files are both present --------------------------------------
{
  count=$(migration_entries | grep -c '^core|.*|0060' || true)
  [ "$count" -ge 2 ] && assert 1 "both 0060-prefixed core files are discovered ($count)" \
                     || assert 0 "both 0060-prefixed core files are discovered (got $count)"
}

# --- 5b. the initdb ledger recorder sorts after every real migration --------------------------
{
  last=$(migration_entries | tail -1)
  case "$last" in
    "core|"*"|9999_record_initdb_ledger.sh") assert 1 "the initdb ledger recorder sorts last, so it records files that already ran" ;;
    *) assert 0 "the initdb ledger recorder sorts last (last entry: '$last')" ;;
  esac
}

# --- 6. a package with a migrations directory is discovered ----------------------------------
{
  # None ship one yet, so this asserts the shape is reachable rather than that it is populated: a
  # fabricated package must appear, with its manifest id, after core.
  fixture="$STUB_DIR/plugins-demo"
  mkdir -p "$fixture/src" "$fixture/migrations"
  printf "export const info = {\n  id: 'demo-pkg',\n};\n" > "$fixture/src/index.ts"
  printf 'create table demo(a int);\n' > "$fixture/migrations/0001_demo.sql"

  PLUGIN_DIRS=("$STUB_DIR")
  got=$(migration_entries | grep '^demo-pkg|' | head -1)
  case "$got" in
    "demo-pkg|$fixture/migrations/0001_demo.sql|0001_demo.sql") assert 1 "a package migrations directory is discovered under its manifest id" ;;
    *) assert 0 "a package migrations directory is discovered under its manifest id (got '$got')" ;;
  esac
}

echo
if [ "$failures" -eq 0 ]; then
  echo "migrate discovery: $checks checks passed"
  exit 0
fi
echo "migrate discovery: $failures of $checks checks FAILED"
exit 1
