#!/usr/bin/env bash
# Dibbler/scripts/purge.sh — destroy one package's data, deliberately.
#
# This is the operator half of the package lifecycle (docs/modularity.md §11). It is a script rather
# than a UI button because its only undo is a backup, and because a checkbox that can delete a
# household's history is not a checkbox.
#
# What it does NOT do: disable the package, or remove its directory. Disable is the checkbox;
# uninstalling is `rm -rf plugins/<id>` plus a deploy. Purge is the third, irreversible act, and it
# refuses to run if anything outside the package depends on what it would remove.
#
# Privileges: it runs the compiled purge as the *superuser*, because dropping a table requires
# ownership and every application table is owned by `dibbler_admin`. That is the same reason
# db/migrations run as the superuser, and it is why the credentials come from secrets.enc.env here
# rather than from the container's own environment.
#
# Usage:
#   scripts/purge.sh <plugin-id>              # purge for real
#   scripts/purge.sh <plugin-id> --dry-run    # report what would go; change nothing
#
# The plugin id is the manifest id, not the directory name: `library`, not `irc`.
#
# Safety, in order of how much it matters:
#   - `--dry-run` exists and is the sensible first command.
#   - `core` is refused: it is the migration ledger's id for db/migrations/.
#   - the sequence itself refuses when a surviving object depends on a table (an agent-authored view
#     joining a plugin table, say), and names what to remove first.
#   - it reports every removal, every thing it could not remove, and every item it left behind with
#     the reason.
#
# Environment
#   DIBBLER_PG_CONTAINER          default dibbler-postgres
#   SOPS_AGE_KEY_FILE              default <workspace>/.secrets/dibbler-age-key.txt
#   (PG credentials are read from the stack's secrets.enc.env, never from this shell.)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE_ROOT="$(cd "$REPO_ROOT/.." && pwd)"
STACKS_DIBBLER="$WORKSPACE_ROOT/stacks/dibbler"
CONTAINER="${DIBBLER_PG_CONTAINER:-dibbler-postgres}"

usage() {
  echo "usage: $(basename "$0") <plugin-id> [--dry-run]" >&2
  echo "       the id is the manifest id (e.g. 'library', not 'irc')" >&2
  exit 1
}

plugin_id="${1:-}"
[ -n "$plugin_id" ] || usage
shift || true

dry_run=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run="--dry-run" ;;
    *) echo "purge: unrecognised argument '$arg'" >&2; usage ;;
  esac
done

case "$plugin_id" in
  core) echo "purge: refusing the reserved id 'core' — that is the migration ledger's id for db/migrations/" >&2; exit 1 ;;
  *[!a-z0-9_-]*) echo "purge: '$plugin_id' is not a valid manifest id" >&2; exit 1 ;;
esac

[ -d "$STACKS_DIBBLER" ] || { echo "purge: stack directory not found at $STACKS_DIBBLER" >&2; exit 1; }
[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)" = "true" ] \
  || { echo "purge: container '$CONTAINER' is not running" >&2; exit 1; }

export SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-$WORKSPACE_ROOT/.secrets/dibbler-age-key.txt}"

# Run inside the orchestrator container: node and the compiled purge live there, and compose puts it
# on the same network as Postgres. The superuser credentials come from the encrypted env file, piped
# in as individual `-e` values so nothing is written to disk and no quoting is re-parsed by a shell.
#
# Only the four values the purge needs are extracted, rather than exporting the whole secrets file into
# a child process: a purge has no business holding the LLM API keys.
echo "purge: ${dry_run:+DRY RUN }${plugin_id}"
cd "$STACKS_DIBBLER"
sops --input-type dotenv --output-type dotenv exec-env secrets.enc.env \
  "docker exec \
     -e DIBBLER_PG_SUPERUSER_PASSWORD \
     -e DIBBLER_PG_HOST \
     -e DIBBLER_PG_PORT \
     -e DIBBLER_PG_DATABASE \
     -e DIBBLER_IRC_DIR \
     -e DIBBLER_DOCUMENTS_DIR \
     dibbler-orchestrator \
     node /app/orchestrator/dist/orchestrator/purgeCli.js --plugin '$plugin_id' $dry_run"
