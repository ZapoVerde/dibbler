#!/usr/bin/env bash
# Dibbler/scripts/secrets.sh — deploy or edit secrets.enc.env without ever writing the decrypted
# plaintext to disk.
#
# Requires `sops`/`age` on PATH and SOPS_AGE_KEY_FILE pointing at the age private key. Keep the key
# somewhere off the host; this script does not care where it lives, only that the standard sops
# variable is set — or omitted, in which case the workspace convention below applies.
#
# --- Which copy is authoritative (changed 2026-12-06) ---
# The ciphertext lives in its OWN private repo, checked out as a sibling of this one
# ($WORKSPACE_ROOT/dibbler-secrets). It was committed here between 82ff26c and now, for a real
# reason — it was the only copy, and the age key and every offsite backup lived on the same disk —
# but committing it to the application repo also meant shipping the key inventory, the age
# recipient and the PC Door token the moment that repo went public. A private sibling repo keeps
# the durability and drops the exposure.
#
# So there are three copies, in strict order of authority:
#
#   1. $DIBBLER_SECRETS_DIR/secrets.enc.env   the private repo — the SOURCE OF TRUTH
#   2. $STACKS_DIBBLER/secrets.enc.env         derived; deploy.sh copies it from (1) every deploy
#   3. (nothing in this repo — .gitignore lists the name so a stray copy is visible)
#
# `edit` therefore opens (1). Editing (2) by hand is silently reverted by the next deploy. If the
# two ever differ, this script says so rather than guessing which one you meant.
#
# Usage:
#   scripts/secrets.sh deploy [docker compose args...]   # default: up -d --build
#   scripts/secrets.sh edit                              # sops's own edit mode: decrypts to a
#                                                         # secure temp file, opens $EDITOR,
#                                                         # re-encrypts and shreds on save.
#   scripts/secrets.sh run-env <command...>              # run a command with the vars in scope
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE_ROOT="$(cd "$REPO_ROOT/.." && pwd)"
STACKS_DIBBLER="$WORKSPACE_ROOT/stacks/dibbler"
SECRETS_DIR="${DIBBLER_SECRETS_DIR:-$WORKSPACE_ROOT/dibbler-secrets}"
CIPHERTEXT_SOURCE="$SECRETS_DIR/secrets.enc.env"
CIPHERTEXT_STACK="$STACKS_DIBBLER/secrets.enc.env"

SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-$WORKSPACE_ROOT/.secrets/dibbler-age-key.txt}"
export SOPS_AGE_KEY_FILE

cmd="${1:-}"
shift || true

require_key() {
  # The key is knowable before anything mutates, so check it first and say what to do about it.
  if [ ! -r "$SOPS_AGE_KEY_FILE" ]; then
    echo "secrets: no readable age key at $SOPS_AGE_KEY_FILE" >&2
    echo "secrets: nothing was changed." >&2
    echo "secrets: set SOPS_AGE_KEY_FILE, or place the key at" >&2
    echo "secrets: \$WORKSPACE_ROOT/.secrets/dibbler-age-key.txt." >&2
    exit 1
  fi
}

require_ciphertext() {
  # The source of truth is a sibling checkout, so the failure mode to explain is "you are missing
  # the secrets repo", not "this checkout is incomplete" (which is what this said while the file
  # was committed here).
  if [ ! -f "$CIPHERTEXT_SOURCE" ]; then
    echo "secrets: no $CIPHERTEXT_SOURCE" >&2
    echo "secrets: the ciphertext lives in its own private repo, checked out as a sibling of this" >&2
    echo "secrets: one — it is not part of the application tree and is never in a fresh clone." >&2
    echo "secrets: clone it:" >&2
    echo "secrets:   git clone <secrets-repo-url> $SECRETS_DIR" >&2
    echo "secrets: or point DIBBLER_SECRETS_DIR at an existing checkout." >&2
    echo "secrets: if you are bringing up a NEW deployment, generate your own first — docs/install.md step 3." >&2
    exit 1
  fi
}

warn_if_diverged() {
  # Only meaningful once the deploy tree exists. deploy.sh copies (1) over (2) immediately before
  # it calls run-env, so after a sync these are identical by construction; a difference here means
  # someone edited the deploy-tree copy by hand, and the next deploy will silently overwrite it.
  if [ -f "$CIPHERTEXT_STACK" ] && ! cmp -s "$CIPHERTEXT_SOURCE" "$CIPHERTEXT_STACK"; then
    echo "secrets: WARNING: the two copies differ." >&2
    echo "secrets:   source of truth: $CIPHERTEXT_SOURCE" >&2
    echo "secrets:   deployed:        $CIPHERTEXT_STACK" >&2
    echo "secrets: the deploy tree is regenerated from the source every deploy, so an edit made" >&2
    echo "secrets: only there is lost. Edit the source (scripts/secrets.sh edit) and commit it." >&2
  fi
}

case "$cmd" in
  deploy)
    require_key
    require_ciphertext
    warn_if_diverged
    # The deploy tree copy is what compose mounts into the container, so it is the one whose values
    # must be in the environment. Using it here keeps "what ran" and "what the container sees"
    # identical; the divergence warning above covers the case where they disagree. If it is missing
    # (a deploy that has never run), fall back to the source — same file, one deploy behind.
    [ -f "$CIPHERTEXT_STACK" ] || CIPHERTEXT_STACK="$CIPHERTEXT_SOURCE"
    # The backup container bind-mounts the deploy tree copy by absolute host path. Compose falls
    # back to ./secrets.enc.env relative to that tree; pass the resolved path so a deploy from any
    # workspace layout uses the file this script just staged.
    export DIBBLER_BACKUP_SECRETS_PATH="${DIBBLER_BACKUP_SECRETS_PATH:-$CIPHERTEXT_STACK}"
    cd "$STACKS_DIBBLER"
    # exec-env sets vars via exec's envp directly, not by re-parsing decrypted text through a
    # shell — `source <(sops ... --decrypt)` looked equivalent but silently corrupts any value
    # containing embedded double quotes (DIBBLER_LLM_PROFILES is JSON): bash's own quote-removal
    # strips the JSON's quotes during word-splitting, breaking it. Caught this in testing
    # (2026-07-28) before it became the documented workflow — do not revert to `source`.
    sops --input-type dotenv --output-type dotenv exec-env "$CIPHERTEXT_STACK" \
      "docker compose up -d --build $*"
    ;;
  edit)
    require_key
    require_ciphertext
    # Edit the source of truth in the private repo, not the deploy tree (which is derived).
    cd "$SECRETS_DIR"
    sops --input-type dotenv --output-type dotenv "$CIPHERTEXT_SOURCE"
    echo "secrets: edited $CIPHERTEXT_SOURCE" >&2
    echo "secrets: commit and push it in the secrets repo before deploying:" >&2
    echo "secrets:   git -C $SECRETS_DIR commit -am '<what changed>' && git -C $SECRETS_DIR push" >&2
    ;;
  run-env)
    require_key
    require_ciphertext
    warn_if_diverged
    [ -f "$CIPHERTEXT_STACK" ] || CIPHERTEXT_STACK="$CIPHERTEXT_SOURCE"
    cd "$STACKS_DIBBLER"
    cmd="$1"
    shift
    sops --input-type dotenv --output-type dotenv exec-env "$CIPHERTEXT_STACK" "$cmd $*"
    ;;
  *)
    echo "usage: $(basename "$0") deploy [docker compose args...] | edit | run-env <command...>" >&2
    exit 1
    ;;
esac
