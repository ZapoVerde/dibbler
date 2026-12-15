#!/bin/bash
# Keep the member-ops role's password in step with the deployed secret.
#
# Why this is separate from db/migrations/0126_member_role_separation.sh
# ---------------------------------------------------------------------
# The role, its grants, the audit table and the door are schema: they belong in the migration ledger
# and change once. The *password* is a deployment secret that can rotate, and it has to survive a
# container that was started before the secret existed. Folding both into one file made the first
# deploy of 0126 set NOLOGIN (the postgres container did not yet have the variable, because
# deploy.sh migrates against the running old container before recreating anything) and then never
# set it again, because the migration was already recorded as applied.
#
# So this runs on every deploy, from the decrypted secret environment, and is a no-op when the role
# already has that password. Rotating is therefore: edit the secret, deploy.
#
# Usage (deploy.sh does this for you, under `sops exec-env`):
#   scripts/member-role-password.sh
#
# Refuses rather than blanks: an unset variable means "nothing to do", never `PASSWORD ''`.
set -euo pipefail

CONTAINER="${DIBBLER_PG_CONTAINER:-dibbler-postgres}"
SUPERUSER="${DIBBLER_PG_SUPERUSER:-dibbler_admin}"
DATABASE="${DIBBLER_PG_DATABASE:-dibbler}"

if [ -z "${DIBBLER_MEMBER_OPS_PASSWORD:-}" ]; then
  echo "member-role-password: DIBBLER_MEMBER_OPS_PASSWORD is unset — leaving the role as it is."
  echo "  The Users panel can list and rename members but cannot grant or revoke admin until it is set."
  exit 0
fi

if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)" != "true" ]; then
  echo "member-role-password: $CONTAINER is not running — skipping."
  exit 0
fi

# -e rather than interpolating the password into the command line: a value in an argv is visible in
# `ps` to every process on the host, and this one can write users.is_admin. \getenv reads it from the
# child's environment inside psql, which keeps it out of argv entirely.
docker exec -i -e DIBBLER_MEMBER_OPS_PASSWORD "$CONTAINER" \
  psql -q -v ON_ERROR_STOP=1 -U "$SUPERUSER" -d "$DATABASE" <<'EOSQL'
\getenv ops_password DIBBLER_MEMBER_OPS_PASSWORD

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dibbler_member_ops') THEN
    -- The migration has not run yet. Say so plainly rather than failing with "role does not exist".
    RAISE EXCEPTION
      'dibbler_member_ops does not exist — apply db/migrations/0126_member_role_separation.sh first';
  END IF;
END
$$;

ALTER ROLE dibbler_member_ops LOGIN PASSWORD :'ops_password';
EOSQL

echo "member-role-password: dibbler_member_ops can log in."
