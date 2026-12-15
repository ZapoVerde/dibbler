#!/usr/bin/env bash
# Compile-on-save for the orchestrator and, optionally, plugin packages.
#
#   npm run watch                 # orchestrator only (the common case)
#   npm run watch -- --all        # orchestrator + every plugins/* package
#   npm run watch -- email books  # orchestrator + named packages
#
# This is a build/type-check loop, not a server runner: the orchestrator still needs its Postgres
# and provider env. It exists so a plugin edit fails or compiles immediately instead of at the end
# of a deploy. `npm run dev` adds the Vite UI on top.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TSC="$ROOT/node_modules/.bin/tsc"

if [ ! -x "$TSC" ]; then
  echo "watch: $TSC not found — run npm install at the repo root first" >&2
  exit 1
fi

PIDS=()
cleanup() {
  trap - INT TERM EXIT
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

start() {
  local label="$1"
  local project="$2"
  echo "watch: $label"
  "$TSC" --watch --preserveWatchOutput --pretty false -p "$project" &
  PIDS+=("$!")
}

start "orchestrator" "$ROOT/orchestrator"

# The same two roots the loader scans: host-owned packages and drop-in checkouts
# (docs/external-plugins.md). A named package resolves in either, first root wins.
PLUGIN_ROOTS=("$ROOT/plugins" "$ROOT/plugins-ext")

plugin_dir() {
  local id="$1" base
  for base in "${PLUGIN_ROOTS[@]}"; do
    if [ -f "$base/$id/tsconfig.json" ]; then
      printf '%s\n' "$base/$id"
      return 0
    fi
  done
  return 1
}

if [ "${1:-}" = "--all" ]; then
  for base in "${PLUGIN_ROOTS[@]}"; do
    for dir in "$base"/*/; do
      [ -f "${dir}tsconfig.json" ] || continue
      start "${base#"$ROOT/"}/$(basename "$dir")" "${dir%/}"
    done
  done
elif [ "$#" -gt 0 ]; then
  for id in "$@"; do
    dir=$(plugin_dir "$id") || {
      echo "watch: no such plugin: $id" >&2
      exit 1
    }
    start "${dir#"$ROOT/"}" "$dir"
  done
fi

echo "watch: ready — Ctrl-C stops every watcher"
wait
