#!/bin/bash
# Convert pre-sealing ciphertext into `v2.` values, so the legacy read path can stay removed.
#
# Why this exists
# ---------------
# `open()` used to fall back to the legacy `encrypt()` format, so a SEQTA session cookie written
# before sealing survived the deploy that introduced it. That fallback skipped the AAD check, which
# made `open()` a general decryptor: measured against the live database, a package declaring no
# credentials recovered the household Brave key by passing it `provider_credentials.ciphertext`.
#
# So the fallback is gone, and every legacy row must be converted or it becomes unreadable. This is
# that conversion, and it has to run BEFORE the image that refuses legacy values starts.
#
# Ordering (scripts/deploy.sh does this)
# -------------------------------------
#   1. sync the deployed tree
#   2. apply migrations against the still-running old container
#   3. run this, into the still-running old container   ← new code, old process
#   4. recreate the container with the new image
#
# Step 3 runs the NEW re-seal script inside the OLD container. That is deliberate and safe: `seal()`
# did not change between the two builds, so the old process can write the new format. Doing it after
# the recreate would mean the new process boots with unreadable rows and its background loops hit
# them before anything converts them.
#
# Requires DIBBLER_PG_SUPERUSER_PASSWORD: both tables are RLS-forced and `withSystemScope` sets no
# current user, so reading as the app role silently sees zero rows and reports "nothing to do".
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${DIBBLER_ORCHESTRATOR_CONTAINER:-dibbler-orchestrator}"
SCRIPT_SRC="$REPO_ROOT/orchestrator/dist/scripts/resealLegacy.js"

if [ ! -f "$SCRIPT_SRC" ]; then
  echo "reseal-legacy: $SCRIPT_SRC is missing — run 'npm run build --workspace=orchestrator' first." >&2
  exit 1
fi

if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" != "true" ]; then
  # First ever deploy: the volume is empty, so there is no legacy ciphertext to convert.
  echo "reseal-legacy: $CONTAINER is not running — nothing to convert."
  exit 0
fi

if [ -z "${DIBBLER_PG_SUPERUSER_PASSWORD:-}" ]; then
  echo "reseal-legacy: DIBBLER_PG_SUPERUSER_PASSWORD is unset." >&2
  echo "  Refusing to run: as the app role this script sees zero rows (RLS) and would report" >&2
  echo "  success while converting nothing. Run it under scripts/secrets.sh run-env." >&2
  exit 1
fi

docker exec "$CONTAINER" mkdir -p /app/orchestrator/dist/scripts
docker cp "$SCRIPT_SRC" "$CONTAINER:/app/orchestrator/dist/scripts/resealLegacy.js" >/dev/null

# -e rather than in the command line, so the superuser password never appears in `ps`.
docker exec -e DIBBLER_PG_SUPERUSER_PASSWORD "$CONTAINER" \
  node /app/orchestrator/dist/scripts/resealLegacy.js
