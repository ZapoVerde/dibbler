#!/usr/bin/env bash
# Dibbler/scripts/deploy.sh — one-command deploy of the orchestrator stack.
#
# Three jobs, in order:
#   1. Sync the committed tree (HEAD) into stacks/dibbler, so the image is built from exactly
#      what is committed rather than whatever the deploy tree last held. Uncommitted edits are
#      never deployed; files that exist only in the deploy tree (secrets.enc.env, node_modules)
#      are left untouched — and secrets.enc.env is copied in from its own repo, since it is no
#      longer part of this tree to be archived. Files this commit no longer contains are pruned
#      first: `tar -x` overwrites but never deletes, so a removed source file would otherwise
#      linger in the build context and still be compiled.
#   2. Apply pending migrations — BEFORE the container is recreated.
#   3. Hand off to scripts/secrets.sh, which decrypts secrets.enc.env straight into the compose
#      environment. The workspace age key is supplied when the caller hasn't set one.
#
# --- Why step 2 is here and not left to the operator ---
# Migrations run as the superuser through db/migrate.sh, not from the orchestrator: dibbler_app has
# no CREATE on schema public, deliberately, so the app cannot reshape its own schema at runtime.
# That makes applying them a deploy responsibility, and leaving it out has already caused two
# incidents of the same shape — 0115 and 0117 each added a table the orchestrator reads during
# boot, and the recreated container restart-looped on `relation "…" does not exist` until someone
# ran `db/migrate.sh apply` by hand.
#
# The ordering is the point: migrate against the OLD image while it is still running, then recreate.
# Doing it the other way round gives the new container a window where its own boot query fails.
#
# A migration failure aborts the deploy before anything is recreated, which leaves the running
# stack untouched and the operator with one clear error instead of a crash loop.
#
# On a brand-new volume there is nothing to do here: Postgres has already run every file through
# docker-entrypoint-initdb.d, and db/migrate.sh's own safety rail refuses to replay them (empty
# ledger against a populated database points at `baseline`). That case is detected and skipped
# rather than treated as an error, because "first ever deploy" must not need a manual step either.
#
# The sync is here rather than left to the caller because the deploy runner (Boss) cannot write to
# the deploy tree: without it, `bun run deploy` would cheerfully rebuild from a stale tree and
# report success. One command, one source of truth.
#
# Usage: scripts/deploy.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE_ROOT="$(cd "$REPO_ROOT/.." && pwd)"
STACKS_DIBBLER="$WORKSPACE_ROOT/stacks/dibbler"
PG_CONTAINER="${DIBBLER_PG_CONTAINER:-dibbler-postgres}"

if [ ! -d "$STACKS_DIBBLER" ]; then
  echo "deploy: stack directory not found at $STACKS_DIBBLER" >&2
  exit 1
fi

# --- step 0: resolve the deploy key BEFORE anything mutates ------------------------------------
#
# This used to happen at step 3, just before the sops handoff, which meant a missing or
# unreachable key was discovered only after step 1 had rewritten the deploy tree and step 2 had
# applied migrations. The failure message then said "the running stack has not been touched" —
# true of the container, and false of the database and the tree. The key is knowable up front and
# needs nothing those steps produce, so it is checked here instead.
SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-$WORKSPACE_ROOT/.secrets/dibbler-age-key.txt}"
export SOPS_AGE_KEY_FILE
if [ ! -r "$SOPS_AGE_KEY_FILE" ]; then
  echo "deploy: no readable age key at $SOPS_AGE_KEY_FILE" >&2
  echo "deploy: nothing was synced and no migration has run." >&2
  echo "deploy: set SOPS_AGE_KEY_FILE, or place the key at" >&2
  echo "deploy: \$WORKSPACE_ROOT/.secrets/dibbler-age-key.txt." >&2
  exit 1
fi

# --- step 0b: resolve the ciphertext source, for the same reason -------------------------------
#
# secrets.enc.env is NOT in this repo. It lives in its own private repo, a sibling checkout, and is
# copied into the deploy tree at step 1d — `git archive` no longer carries it, which is the point.
# The presence of that source is knowable now, and a missing one is an operator error that should
# not be discovered after the tree was rewritten and migrations were applied. So it is checked
# here, beside the key, and step 1d only copies it.
#
# EARLY MISSING IS ONLY FATAL WHEN THERE IS NO FALLBACK. A first install has neither a secrets repo
# (docs/install.md step 3 creates it) nor a deploy tree, so it is fatal there too — but an
# established deployment may legitimately be running an existing deploy-tree copy while the sibling
# checkout is missing for reasons that are not a bug, so that case warns and continues.
SECRETS_DIR="${DIBBLER_SECRETS_DIR:-$WORKSPACE_ROOT/dibbler-secrets}"
CIPHERTEXT_SOURCE="$SECRETS_DIR/secrets.enc.env"
CIPHERTEXT_STACK="$STACKS_DIBBLER/secrets.enc.env"
if [ ! -f "$CIPHERTEXT_SOURCE" ]; then
  if [ -f "$CIPHERTEXT_STACK" ]; then
    echo "deploy: WARNING: no ciphertext at $CIPHERTEXT_SOURCE" >&2
    echo "deploy:   using the existing deploy-tree copy, which may be stale." >&2
    echo "deploy:   the secrets repo should be checked out at $SECRETS_DIR," >&2
    echo "deploy:   or DIBBLER_SECRETS_DIR should point at it. See SECURITY.md." >&2
  else
    echo "deploy: no ciphertext at $CIPHERTEXT_SOURCE and none in the deploy tree." >&2
    echo "deploy: a first install creates this in docs/install.md step 3; nothing has been" >&2
    echo "deploy: synced, migrated, or recreated — the running stack is untouched." >&2
    exit 1
  fi
fi

# The manifest is written after a successful sync; it is the only record of what the previous
# deploy put here, so it is what makes "deleted upstream" distinguishable from "local runtime
# file" (secrets.enc.env — staged below, never archived — logs, node_modules). It is deliberately
# not itself in the archive, and neither is the ciphertext: both live only in the deploy tree, so
# the prune below can never mistake either for a file HEAD dropped.
MANIFEST="$STACKS_DIBBLER/.deploy-manifest"
NEW_FILES="$(mktemp)"
PRUNED_DIRS="$(mktemp)"
git -C "$REPO_ROOT" ls-tree -r --name-only HEAD | LC_ALL=C sort > "$NEW_FILES"

if [ -f "$MANIFEST" ]; then
  while IFS= read -r stale; do
    case "$stale" in
      "" | /* | *..*) continue ;;  # never let a malformed entry escape the deploy tree
    esac
    rm -f "$STACKS_DIBBLER/$stale"
    # Remember the directory so it can be removed if this was its last file. `rmdir` is used below
    # rather than `rm -rf` precisely so a directory that still holds something — node_modules, a
    # runtime log — is left alone.
    printf '%s\n' "$(dirname "$STACKS_DIBBLER/$stale")" >> "$PRUNED_DIRS"
  done < <(LC_ALL=C comm -23 <(LC_ALL=C sort "$MANIFEST") "$NEW_FILES")
fi

git -C "$REPO_ROOT" archive --format=tar HEAD | tar -x -C "$STACKS_DIBBLER"
cp "$NEW_FILES" "$MANIFEST"

# --- step 1b: remove directories the prune emptied ----------------------------------------------
#
# `tar -x` overwrites but never deletes, so pruning a file leaves its directory. A package deleted
# wholesale (a retired plugin moved into a package) therefore stayed behind as an empty directory —
# and since the loader scans children of plugins/ as packages, every boot logged
# "skipping plugin directory with no resolvable entry point". The same happened to every directory a
# code move emptied: harmless, and exactly the kind of noise that makes a real warning easy to miss.
#
# So this sweeps empty directories as well as the ones this run pruned, deepest first so a nested
# empty tree collapses in one pass. `rmdir` is deliberate: it refuses a non-empty directory, so this
# can only ever remove a directory it did not need to inspect. `node_modules` is excluded because
# npm owns its layout, and a bind-mounted runtime directory is busy, so rmdir declines it without
# any special case here.
if [ -s "$PRUNED_DIRS" ]; then
  LC_ALL=C sort -ru "$PRUNED_DIRS" | while IFS= read -r dir; do
    case "$dir" in
      "$STACKS_DIBBLER"/*) ;;
      *) continue ;;
    esac
    [ "$dir" = "$STACKS_DIBBLER" ] && continue
    rmdir "$dir" 2>/dev/null || true
  done
fi

# Repeated rather than once: `find -depth` orders its own traversal correctly, but the reader here
# is a pipeline consuming output lazily, so a parent can be tested before its child is gone. Three
# passes settles any realistic nesting (the deepest tree a code move has left behind was four
# levels); a pass that removes nothing ends the loop.
for _ in 1 2 3; do
  removed=0
  while IFS= read -r dir; do
    if rmdir "$dir" 2>/dev/null; then
      removed=1
    fi
  done <<EOF
$(find "$STACKS_DIBBLER" -mindepth 2 -type d -empty -not -path '*/node_modules/*' 2>/dev/null)
EOF
  if [ "$removed" -eq 0 ]; then
    break
  fi
done

rm -f "$NEW_FILES" "$PRUNED_DIRS"

# --- step 1c: stage drop-in packages ---------------------------------------------------------
#
# plugins-ext/ is not in git — each child is its own repo, reached through a symlink — so the archive
# above did not carry it. Stage it dereferenced, because the image build cannot follow a symlink that
# points outside its context. `-h` is the whole point: without it the deploy tree gets a dangling
# link and the image quietly ships without the package.
#
# This runs BEFORE migrations so `migrate.sh apply` sees a package's own migrations/ below.
PLUGINS_EXT_SOURCE="$REPO_ROOT/plugins-ext"
PLUGINS_EXT_TARGET="$STACKS_DIBBLER/plugins-ext"
case "$PLUGINS_EXT_TARGET" in
  "$STACKS_DIBBLER"/*) ;;
  *) echo "deploy: refusing to stage outside the deploy tree: $PLUGINS_EXT_TARGET" >&2; exit 1 ;;
esac
if [ -d "$PLUGINS_EXT_SOURCE" ]; then
  rm -rf "$PLUGINS_EXT_TARGET"
  mkdir -p "$PLUGINS_EXT_TARGET"
  ( cd "$PLUGINS_EXT_SOURCE" && tar -chf - \
      --exclude=.git --exclude=node_modules --exclude=logs . ) \
    | ( cd "$PLUGINS_EXT_TARGET" && tar -xf - )
fi

# --- step 1d: stage the ciphertext from its own repo --------------------------------------------
#
# `git archive` above no longer carries secrets.enc.env, so something has to put it in the deploy
# tree — otherwise compose mounts a stale copy (or nothing) and the deploy silently runs on last
# week's keys. `$CIPHERTEXT_SOURCE` was resolved and its presence settled at step 0b; this only
# copies, and only when there is something to copy.
#
# Not being in `git archive` also means it is not in the manifest, so the prune loop above cannot
# delete it as "a file HEAD no longer contains" — it lives in the deploy tree only, like node_modules.
case "$CIPHERTEXT_STACK" in
  "$STACKS_DIBBLER"/*) ;;
  *) echo "deploy: refusing to stage outside the deploy tree: $CIPHERTEXT_STACK" >&2; exit 1 ;;
esac
if [ -f "$CIPHERTEXT_SOURCE" ]; then
  cp "$CIPHERTEXT_SOURCE" "$CIPHERTEXT_STACK"
  chmod 600 "$CIPHERTEXT_STACK"
  echo "deploy: staged secrets.enc.env from $SECRETS_DIR"
fi

# --- step 2: migrations, against the running old image -----------------------------------------
#
# Run from the deployed tree (not REPO_ROOT) so the files applied are the files this deploy shipped.
if [ "$(docker inspect -f '{{.State.Running}}' "$PG_CONTAINER" 2>/dev/null || true)" = "true" ]; then
  echo "deploy: applying migrations against $PG_CONTAINER"
  if ! "$STACKS_DIBBLER/db/migrate.sh" apply; then
    echo "deploy: migrations FAILED — the running stack has not been touched." >&2
    echo "deploy: fix the migration and re-run; nothing was recreated." >&2
    exit 1
  fi
else
  # First ever deploy, or Postgres stopped. Nothing to migrate yet: initdb runs the whole stream on
  # a fresh volume, and a stopped container has no schema to inspect.
  echo "deploy: $PG_CONTAINER is not running — skipping migrations (fresh volume handles them at initdb)"
fi

# --- step 2b: the schema snapshot must still describe the database ------------------------------
#
# db/schema.sql is a photograph of the live schema, and it had drifted by three migrations before
# anything noticed — because regenerating it was a thing someone had to remember. A written rule with
# no check is a preference; this is the check.
#
# It runs AFTER migrations, and that ordering is the whole reason it can work at all: before them the
# live database is a migration behind the tree, so a deploy that shipped a migration would always
# fail. After them, the database is at the tree's version and the comparison is meaningful.
#
# Failing here is the same shape as a migration failure: the tree is synced and the database is
# migrated, but the container has not been recreated, so the old image is still serving. Re-running
# after `scripts/schema-snapshot.sh` picks up where this left off — migrations are recorded, so the
# second run is a no-op for them.
#
# Run from the DEPLOY tree, not the working copy: the question is whether the tree this deploy is
# about to build from matches the database, and that is `$STACKS_DIBBLER/db/schema.sql`.
#
# The escape hatch exists for one real case: rolling back to an older commit. Migrations do not run
# backwards, so the database keeps the newer columns while the older tree's snapshot describes the
# older shape — the check would block a rollback that is otherwise fine, because every migration so
# far has been additive. Set DIBBLER_DEPLOY_SKIP_SCHEMA_CHECK=1 when that is what you are doing,
# and say why in the change you are making: a skip in a normal forward deploy means the snapshot was
# not regenerated, which is the thing this exists to catch.
if [ "${DIBBLER_DEPLOY_SKIP_SCHEMA_CHECK:-0}" = "1" ]; then
  echo "deploy: skipping the schema-snapshot check (DIBBLER_DEPLOY_SKIP_SCHEMA_CHECK=1)"
elif [ "$(docker inspect -f '{{.State.Running}}' "$PG_CONTAINER" 2>/dev/null || true)" = "true" ]; then
  echo "deploy: checking db/schema.sql against $PG_CONTAINER"
  if ! "$STACKS_DIBBLER/scripts/schema-snapshot.sh" --check; then
    echo "deploy: the schema snapshot is stale — the running stack has not been touched." >&2
    echo "deploy: regenerate it and commit, then re-run:" >&2
    echo "deploy:   scripts/schema-snapshot.sh" >&2
    echo "deploy: If this deploy shipped no migration, the live schema has been changed by hand —" >&2
    echo "deploy: that is drift, and it needs a migration rather than a regenerated snapshot." >&2
    echo "deploy: Rolling back to an older commit? Set DIBBLER_DEPLOY_SKIP_SCHEMA_CHECK=1." >&2
    exit 1
  fi
fi

# SOPS_AGE_KEY_FILE was resolved and checked at step 0, before the tree or the database was touched.

# The staging path (a one-off adoption, or the door-led adoption) needs the tree
# synced and pruned, but NOTHING that acts against the running stack: reseal-legacy and the
# member-ops password exec into the live postgres, and the handoff starts containers. With the old
# stack still on the old names, those steps belong to the moment the renamed stack actually starts.
# DIBBLER_DEPLOY_NO_UP=1 stops after sync + prune + the migration check; the first normal deploy
# afterwards runs everything skipped here.
if [ "${DIBBLER_DEPLOY_NO_UP:-0}" = "1" ]; then
  echo "deploy: DIBBLER_DEPLOY_NO_UP=1 — tree synced and pruned; not touching the running stack (staging path)"
  exit 0
fi

# --- step 3: retire legacy ciphertext, against the still-running old container -------------------
#
# Before the recreate, and that order is load-bearing: `open()` no longer accepts a legacy value, so
# the new process would boot with unreadable rows and its loops would hit them before anything
# converted them. Running here means the new image starts on `v2.` data only.
#
# The script itself is the one in the working tree, copied into the old container — `seal()` did not
# change between the two builds, so the old runtime can write the new format. It is idempotent: a
# deploy with nothing to convert says so and exits.
echo "deploy: converting any pre-sealing ciphertext"
if ! "$REPO_ROOT/scripts/secrets.sh" run-env "$REPO_ROOT/scripts/reseal-legacy.sh"; then
  echo "deploy: re-sealing FAILED — the running stack has not been touched." >&2
  echo "deploy: the new image refuses legacy values, so this has to be fixed before it ships." >&2
  exit 1
fi

# The member-ops password, on every deploy. Separate from the migration on purpose: 0126 creates the
# role NOLOGIN and is recorded as applied after its first run, so a password written there would be
# set once — with whatever the container happened to have at that moment — and never updated again.
# A secret has to survive a rotation, and on the deploy that introduces 0126 the migration runs
# against the *previous* container, which does not have the variable yet.
echo "deploy: syncing the member-ops role password"
"$REPO_ROOT/scripts/secrets.sh" run-env "$REPO_ROOT/scripts/member-role-password.sh"

# Every long-running service is part of this stack's own code. Updating only the orchestrator would
# leave the WhatsApp bridge running the previous image after a source change. A deployment may
# carry an optional source-engine service in its compose file; deploy it too when present, while a
# core-only public tree (without that service) deploys just the two core services.
#
# Not `exec` here, deliberately: the prune below has to run after the build, and `exec` would have
# replaced this shell before it could. The exit status still comes from the compose call, and the
# `set -e` above still aborts the deploy if it fails.
DEPLOY_SERVICES=(orchestrator whatsapp-bridge)
# A deployment may declare extra services (e.g. an optional source engine) in a deployment-only
# manifest excluded from the public export; deploy them when present.
EXTRA_SERVICES_FILE="$STACKS_DIBBLER/scripts/deploy-extra-services.txt"
if [ -f "$EXTRA_SERVICES_FILE" ]; then
  while IFS= read -r service; do
    case "$service" in
      "" | \#*) continue ;;
    esac
    DEPLOY_SERVICES+=("$service")
  done < "$EXTRA_SERVICES_FILE"
fi
"$REPO_ROOT/scripts/secrets.sh" deploy "${DEPLOY_SERVICES[@]}"

# `up --build` retags dibbler-orchestrator:latest and leaves the previous build dangling — at this
# stack's deploy rate that is dozens of images a day, which is what filled the disk in November.
# The 24h filter keeps the sweep away from anything a rollback might reach for; and prune will not
# touch an image a container references, running or stopped.
docker image prune -f --filter until=24h >/dev/null
