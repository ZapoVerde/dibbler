#!/usr/bin/env bash
# Dibbler/scripts/link-dropin.sh — wire a package checkout into the drop-in root.
#
#   scripts/link-dropin.sh ../../chess-openings
#   scripts/link-dropin.sh ../../my-package my-id
#
# The second argument is the link name, and it matters when the checkout's directory name is not
# the package id: the UI verifier and the loader both key on `plugins-ext/<id>`, so a checkout
# whose directory differs from its declared id can be linked under the id the app expects. Defaults
# to the checkout's basename, which is the common case.
#
# Two links, for two different readers:
#
#   1. plugins-ext/<name> -> the checkout, so the loader, Vite's glob and db/migrate.sh see the
#      package without a copy. (docs/external-plugins.md)
#   2. <checkout>/node_modules/@dibbler/orchestrator -> this host's orchestrator, so a local `tsc`
#      or `node` resolving the package from its real path can still find the host. This is needed
#      only because Node resolves a symlink to its realpath; a package copied into the tree resolves
#      from /app/node_modules instead and needs nothing.
#
# Idempotent: re-running replaces both links. It does not install dependencies and does not write
# anything inside Dibbler except the plugins-ext link.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_INPUT="${1:-}"
NAME_INPUT="${2:-}"

if [ -z "$TARGET_INPUT" ]; then
  echo "usage: scripts/link-dropin.sh <path-to-package-checkout> [link-name]" >&2
  exit 1
fi
if [ ! -d "$TARGET_INPUT" ]; then
  echo "link-dropin: not a directory: $TARGET_INPUT" >&2
  exit 1
fi
if [ ! -f "$TARGET_INPUT/package.json" ]; then
  echo "link-dropin: no package.json in $TARGET_INPUT — is this a package checkout?" >&2
  exit 1
fi

TARGET="$(cd "$TARGET_INPUT" && pwd -P)"
NAME="${NAME_INPUT:-$(basename "$TARGET")}"
case "$NAME" in
  "" | . | .. | */* | *\\*)
    echo "link-dropin: invalid link name: $NAME" >&2
    exit 1
    ;;
esac
DROPIN_ROOT="$ROOT/plugins-ext"

mkdir -p "$DROPIN_ROOT"

# Relative when possible, so moving the workspace moves both ends together. `realpath` is GNU
# coreutils (present on the deploy host); fall back to an absolute link rather than fail.
if command -v realpath >/dev/null 2>&1; then
  LINK_TARGET="$(realpath --relative-to="$DROPIN_ROOT" "$TARGET")"
else
  LINK_TARGET="$TARGET"
fi
ln -sfn "$LINK_TARGET" "$DROPIN_ROOT/$NAME"

mkdir -p "$TARGET/node_modules/@dibbler"
ln -sfn "$ROOT/orchestrator" "$TARGET/node_modules/@dibbler/orchestrator"

echo "link-dropin: $DROPIN_ROOT/$NAME -> $LINK_TARGET"
echo "link-dropin: $TARGET/node_modules/@dibbler/orchestrator -> $ROOT/orchestrator"
echo "link-dropin: add node_modules/ to that repo's .gitignore"
echo "link-dropin: now run: npm run watch -- $NAME"
