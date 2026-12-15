#!/usr/bin/env bash
# The one-command local loop: Vite for the native UI, plus a compile watcher for server code.
#
#   npm run dev                  # UI + orchestrator watcher
#   npm run dev -- email         # UI + orchestrator + the Email package checkout
#   DIBBLER_DEV_NO_WATCH=1 npm run dev  # UI only
#
# The Vite dev server proxies /v1 to http://127.0.0.1:8787 (frontend/vite.config.ts), so this
# talks to whatever Dibbler stack is already running — it does not start a second orchestrator
# or a second database. Server-side code is installed by rebuild, not hot-loaded: after a plugin
# change you still rebuild/restart the stack. See docs/development.md and docs/modularity.md §6.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

WATCH_PID=""
cleanup() {
  trap - INT TERM EXIT
  if [ -n "$WATCH_PID" ]; then
    kill "$WATCH_PID" 2>/dev/null || true
    wait "$WATCH_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

if [ "${DIBBLER_DEV_NO_WATCH:-0}" != "1" ]; then
  "$ROOT/scripts/watch.sh" "$@" &
  WATCH_PID=$!
fi

echo "dev: Vite UI — the proxy target is http://127.0.0.1:8787"
npm run dev --workspace=@dibbler/frontend
