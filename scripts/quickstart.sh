#!/usr/bin/env bash
# scripts/quickstart.sh — stage and run the standalone quickstart compose stack.
#
# Stages the working tree into .quickstart/ with plugins-ext dereferenced (so symlinked drop-in
# checkouts outside this repo are included in the Docker build context), then runs
# docker-compose.quickstart.yml with the project name dibbler-quickstart.
#
# Usage:
#   cp .env.quickstart.example .env    # fill in values first
#   scripts/quickstart.sh up           # build and start in the background
#   scripts/quickstart.sh logs
#   scripts/quickstart.sh down
#
# Environment:
#   DIBBLER_ENV_FILE                     env file to pass to compose (default: <repo>/.env)
#   DIBBLER_QUICKSTART_PROJECT           compose project name (default: dibbler-quickstart)
#   DIBBLER_QUICKSTART_EXCLUDE_PLUGINS   comma-separated plugins-ext ids to leave out
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="$REPO_ROOT/.quickstart"
PROJECT="${DIBBLER_QUICKSTART_PROJECT:-dibbler-quickstart}"
ENV_FILE="${DIBBLER_ENV_FILE:-$REPO_ROOT/.env}"
COMPOSE_FILE="docker-compose.quickstart.yml"

cmd="${1:-up}"
shift || true

usage() {
  sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

stage_tree() {
  rm -rf "$STAGE"
  mkdir -p "$STAGE"
  tar -C "$REPO_ROOT" \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./.quickstart' \
    --exclude='./logs' \
    --exclude='./plugins-ext' \
    --exclude='*/node_modules' \
    --exclude='*/dist' \
    --exclude='*.log' \
    -cf - . | tar -C "$STAGE" -xf -

  mkdir -p "$STAGE/plugins-ext"
  if [ -d "$REPO_ROOT/plugins-ext" ]; then
    (
      cd "$REPO_ROOT/plugins-ext"
      tar -chf - --exclude=.git --exclude=node_modules --exclude=dist --exclude=logs .
    ) | tar -C "$STAGE/plugins-ext" -xf -
  fi

  if [ -n "${DIBBLER_QUICKSTART_EXCLUDE_PLUGINS:-}" ]; then
    IFS=',' read -r -a exclude <<< "$DIBBLER_QUICKSTART_EXCLUDE_PLUGINS"
    for id in "${exclude[@]}"; do
      [ -n "$id" ] && rm -rf "$STAGE/plugins-ext/$id"
    done
  fi
}

require_env() {
  if [ ! -f "$ENV_FILE" ]; then
    echo "quickstart: no env file at $ENV_FILE" >&2
    echo "quickstart: copy .env.quickstart.example to .env and fill in the values, then re-run." >&2
    exit 1
  fi
}

compose_in_stage() {
  cd "$STAGE"
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" -p "$PROJECT" "$@"
}

case "$cmd" in
  up)
    require_env
    command -v docker >/dev/null || { echo "quickstart: docker is not on PATH" >&2; exit 1; }
    stage_tree
    compose_in_stage up -d --build "$@"
    bind="$(grep -E '^DIBBLER_QUICKSTART_BIND=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
    port="$(grep -E '^DIBBLER_QUICKSTART_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
    echo "quickstart: Dibbler is starting at http://${bind:-127.0.0.1}:${port:-8787}"
    echo "quickstart: follow logs with: scripts/quickstart.sh logs"
    ;;
  build)
    stage_tree
    compose_in_stage build "$@"
    ;;
  down)
    if [ ! -f "$STAGE/$COMPOSE_FILE" ]; then
      echo "quickstart: nothing staged at $STAGE" >&2
      exit 1
    fi
    compose_in_stage down "$@"
    ;;
  logs)
    if [ ! -f "$STAGE/$COMPOSE_FILE" ]; then
      echo "quickstart: nothing staged at $STAGE" >&2
      exit 1
    fi
    compose_in_stage logs -f "$@"
    ;;
  ps)
    if [ ! -f "$STAGE/$COMPOSE_FILE" ]; then
      echo "quickstart: nothing staged at $STAGE" >&2
      exit 1
    fi
    compose_in_stage ps "$@"
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    echo "quickstart: unknown command '$cmd'" >&2
    usage >&2
    exit 2
    ;;
esac
