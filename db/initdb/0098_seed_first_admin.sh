#!/bin/bash
# Seeds the first human household member on a brand-new volume, so "the stack is up" and "somebody
# can log in" are the same moment. Before this, a fresh install booted into a state where nobody
# could authenticate: every migration seeded only the non-human `system` row, so /v1/whoami 401'd
# and the frontend sat on the unlock screen with no indication of why.
#
# --- Why a shell script and not a .sql file ---
# Every .sql in this directory is also applied by hand to existing volumes
# (the deployment's migration command). A data seed must never do that: an operator re-running
# 0098 against a live database would get a second admin nobody asked for. The guard below makes
# hand-application harmless — it is a no-op as soon as any real member exists — and this file
# documents that explicitly rather than relying on people reading the filename.
#
# --- Why the id is predictable ---
# The first admin's user_id defaults to 00000000-0000-0000-0000-000000000001, one above the seeded
# `system` row. That lets an operator write DIBBLER_API_KEYS *before* the first boot and have the
# key work immediately, with no "boot, read a uuid out of the database, edit secrets, redeploy"
# round trip. Knowing a user_id grants nothing on its own — the bearer key is the secret, and every
# request is scoped server-side from that key map (principles.md §4).
#
# This is the same `key:uuid` shape apiKeyStore.ts has always used; the only change is that the row
# now exists by default. Override DIBBLER_FIRST_ADMIN_USER_ID if you want a different one.
#
# --- What it deliberately does not do ---
# No API key is generated or stored here. A key is a secret (§12), and putting one in the database
# would be a second, unencrypted copy of exactly the value that grants access. The operator supplies
# it through DIBBLER_API_KEYS (or Cloudflare Access resolves the email instead), which is the path
# that already exists.
#
# Runs once, on first container start against an empty volume (docker-entrypoint-initdb.d
# convention), after every .sql file in this directory — it reads users.email, which
# 0097_user_admin_email.sql adds.
set -eo pipefail

SYSTEM_USER_ID='00000000-0000-0000-0000-000000000000'
FIRST_ADMIN_USER_ID="${DIBBLER_FIRST_ADMIN_USER_ID:-00000000-0000-0000-0000-000000000001}"
FIRST_ADMIN_NAME="${DIBBLER_FIRST_ADMIN_NAME:-Admin}"
FIRST_ADMIN_EMAIL="${DIBBLER_FIRST_ADMIN_EMAIL:-}"

# The system row never authenticates and must never be handed to a person. Refuse loudly rather than
# upserting nothing and then reporting success.
if [ "$FIRST_ADMIN_USER_ID" = "$SYSTEM_USER_ID" ]; then
  echo "0098_seed_first_admin: DIBBLER_FIRST_ADMIN_USER_ID must not be the system row (${SYSTEM_USER_ID})." >&2
  exit 1
fi

# Guard: only ever seed an empty install. `system` (0049) is the owner of the builtin prompt stacks
# and never authenticates, so it does not count as a member.
existing=$(psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -tAc \
  "select count(*) from users where user_id <> '00000000-0000-0000-0000-000000000000'")

if [ "$existing" != "0" ]; then
  echo "0098_seed_first_admin: $existing household member(s) already exist — not seeding (safe to re-run)."
  exit 0
fi

# The email is optional: a member with no email can still authenticate with a bearer key. An email
# only resolves through Cloudflare Access if that address is also admitted at the edge — this row
# is the mapping, not the gate (0097's own note).
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v user_id="$FIRST_ADMIN_USER_ID" \
  -v admin_name="$FIRST_ADMIN_NAME" \
  -v admin_email="$FIRST_ADMIN_EMAIL" <<-'EOSQL'
	insert into users (user_id, name, email, is_admin)
	values (
	  :'user_id'::uuid,
	  :'admin_name',
	  nullif(:'admin_email', ''),
	  true
	)
	on conflict (user_id) do nothing;
EOSQL

echo "0098_seed_first_admin: created the first admin (${FIRST_ADMIN_NAME}, ${FIRST_ADMIN_USER_ID})."
echo "  • log in with a bearer key by putting \"<key>:${FIRST_ADMIN_USER_ID}\" in DIBBLER_API_KEYS, or"
if [ -n "$FIRST_ADMIN_EMAIL" ]; then
  echo "  • sign in as ${FIRST_ADMIN_EMAIL} through Cloudflare Access once that address is admitted there."
else
  echo "  • or set DIBBLER_FIRST_ADMIN_EMAIL and redeploy to sign in through Cloudflare Access."
fi
echo "  Manage the rest from Settings → Users (docs/install.md)."
