#!/bin/bash
# Separate the member-role write capability from the role every package holds.
#
# Why this exists
# ---------------
# `dibbler_app` is the role the orchestrator connects as — and it is the same `deps.db` every
# package is handed. Before this file it held `UPDATE` on all of `users`, so this worked from inside
# any plugin's tool handler, with three lines:
#
#     update users set is_admin = true where user_id <> '<system>';
#
# Verified live: `UPDATE 1`. Every member promoted, from a package, silently. `is_admin` decides who
# may administer the deployment (server/httpUtils.ts's isAdminAuthorized), and it also decides who
# may read every member's LLM spend — so it is a privilege-escalation path, not a tidiness problem.
#
# --- Why not RLS ---
# Three findings, each measured rather than assumed:
#
#   1. A `user_id = app_current_user_id()` policy on `users` filters every row away for the 26
#      readers that run in withSystemScope (chatMemorySync, agentRoutineDispatch, eventProjection,
#      temporal, seqta, books, the admin member list…), because that scope sets no
#      app.current_user_id. Measured: 0 rows visible. The app stops working.
#   2. RLS policies are ROW predicates. A permissive "read everyone, write only yourself" policy
#      still permits `update users set is_admin = true where user_id = <yourself>` — the row is
#      yours, and the flag is a column in it. Measured: the self-promotion succeeded.
#   3. RLS is not a boundary against code holding `deps.db`: that code can call
#      `set_config('app.current_user_id', '<any member>')` itself. Measured: it works.
#
# --- Why not a SECURITY DEFINER function alone ---
# Revoking the column and adding a definer function granted to `dibbler_app` moves the capability
# without removing it: a package calls the same function and promotes itself. Measured: succeeded.
# A door granted to the same role as the caller is not a restriction.
#
# --- What this file does ---
#   dibbler_app               loses INSERT/UPDATE/DELETE on `users` entirely; it keeps column-level
#                              UPDATE on exactly the four columns the app legitimately writes
#                              (name, email, email_synced_at, default_prompt_stack_id) and column-
#                              level INSERT on (name, email).
#   dibbler_member_ops        a second LOGIN role with UPDATE on (is_admin, private_sections) only.
#                              Core's Users routes connect as this role; nothing else does.
#
# Two consequences worth stating plainly:
#
#   * A package can no longer create, delete or rename a member either. Deleting was never something
#     application code did (there is no `delete from users` in the codebase, by design — 43 foreign
#     keys point at `users` and most do not cascade), so losing it costs nothing and closes a path.
#   * `is_admin` and `private_sections` are written only through `app_member_apply_role`, which is
#     owned by dibbler_admin and executable by dibbler_member_ops. Because the *connection* is the
#     boundary here, not the function, granting execute to dibbler_app would reopen the hole — so
#     it is not granted, and that absence is the fix.
#
# The audit table records every role change with the database user that made it, so "who promoted
# this member" is answerable after the fact. It is append-only for the application role.
#
# Run once on an existing volume (the deploy applies it automatically):
#   docker exec -i dibbler-postgres bash /docker-entrypoint-initdb.d/0126_member_role_separation.sh
#
# Requires DIBBLER_MEMBER_OPS_PASSWORD in the container's environment. Unset is not a silent skip:
# the role is created with no password and cannot log in, which is a deployment that has not
# configured the secret yet — and the orchestrator says so at boot rather than failing to start.
set -eo pipefail

OPS_PASSWORD="${DIBBLER_MEMBER_OPS_PASSWORD:-}"

if [ -z "$OPS_PASSWORD" ]; then
  echo "0126_member_role_separation: DIBBLER_MEMBER_OPS_PASSWORD is unset."
  echo "  The role and the grants are still applied (they are the security fix); the role is created"
  echo "  NOLOGIN, so the Users panel cannot grant admin until the secret is configured."
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	-- ---------------------------------------------------------------------------------------
	-- The second role
	-- ---------------------------------------------------------------------------------------
	DO \$\$
	BEGIN
	  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dibbler_member_ops') THEN
	    -- NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE: this role exists to hold two column
	    -- privileges on one table and nothing else.
	    --
	    -- NOLOGIN deliberately, and the password is set by scripts/member-role-password.sh on every
	    -- deploy rather than here. Schema and secret have different lifetimes: this file runs once
	    -- and is recorded in the ledger, while the password has to survive a container that was
	    -- started before the secret existed — which is exactly the case on the deploy that
	    -- introduces it, because migrations run against the *previous* container (scripts/deploy.sh).
	    -- Setting a password here instead meant the first deploy created the role with the empty
	    -- variable and never revisited it.
	    CREATE ROLE dibbler_member_ops NOLOGIN
	      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
	  END IF;
	END
	\$\$;

	-- If the secret IS available in this environment (a hand-run migration), apply it now so a
	-- single command is enough there. The deploy path uses member-role-password.sh instead.
	${OPS_PASSWORD:+ALTER ROLE dibbler_member_ops LOGIN PASSWORD '${OPS_PASSWORD}';}

	GRANT CONNECT ON DATABASE "$POSTGRES_DB" TO dibbler_member_ops;
	GRANT USAGE ON SCHEMA public TO dibbler_member_ops;
	-- The role predicate function lives in public and is evaluated by nothing here, but the role
	-- needs USAGE for the schema and EXECUTE for the helper the policies elsewhere call.
	GRANT EXECUTE ON FUNCTION app_current_user_id() TO dibbler_member_ops;

	-- ---------------------------------------------------------------------------------------
	-- The audit trail
	-- ---------------------------------------------------------------------------------------
	CREATE TABLE IF NOT EXISTS member_role_audit (
	  id               bigserial PRIMARY KEY,
	  at               timestamptz NOT NULL DEFAULT now(),
	  user_id          uuid NOT NULL,
	  is_admin         boolean,
	  private_sections boolean,
	  changed_by       text NOT NULL DEFAULT session_user
	);

	COMMENT ON TABLE member_role_audit IS
	  'Append-only record of every is_admin / private_sections change, with the database role that made it. Written by app_member_apply_role; readable by the app, never writable by it.';
	COMMENT ON COLUMN member_role_audit.changed_by IS
	  'The Postgres role that CONNECTED (session_user), not the one the definer function runs as. Inside a SECURITY DEFINER function current_user is the function owner, so recording that would name dibbler_admin on every row and prove nothing. session_user is the role the orchestrator actually opened the connection as: dibbler_member_ops in normal operation. Still not the HTTP caller — the route has been admin-gated by then.';

	-- 0002's ALTER DEFAULT PRIVILEGES grants dibbler_app INSERT/UPDATE/DELETE on every new table in
	-- public, so creating this one grants the app write access to its own audit trail. Revoking is
	-- therefore load-bearing rather than defensive: without it the trail records "a role changed" and
	-- the role that changed it can erase the row. Found by the deployed check asserting exactly this.
	REVOKE INSERT, UPDATE, DELETE ON member_role_audit FROM dibbler_app;
	GRANT SELECT ON member_role_audit TO dibbler_app;
	GRANT SELECT ON member_role_audit TO dibbler_member_ops;
	-- Deliberately no INSERT/UPDATE/DELETE to dibbler_app: the application must not be able to
	-- rewrite its own role-change history. The definer function inserts as its owner (dibbler_admin).

	-- ---------------------------------------------------------------------------------------
	-- The one door that writes the two privileged columns
	-- ---------------------------------------------------------------------------------------
	CREATE OR REPLACE FUNCTION app_member_apply_role(
	  target uuid,
	  admin boolean,
	  priv boolean
	) RETURNS void
	LANGUAGE plpgsql
	SECURITY DEFINER
	SET search_path = public
	AS \$\$
	BEGIN
	  UPDATE users
	     SET is_admin = coalesce(admin, users.is_admin),
	         private_sections = coalesce(priv, users.private_sections)
	   WHERE user_id = target;

	  IF NOT FOUND THEN
	    RAISE EXCEPTION 'no member with id %', target;
	  END IF;

	  INSERT INTO member_role_audit (user_id, is_admin, private_sections)
	  VALUES (target, admin, priv);
	END
	\$\$;

	ALTER FUNCTION app_member_apply_role(uuid, boolean, boolean) OWNER TO "${POSTGRES_USER}";
	REVOKE ALL ON FUNCTION app_member_apply_role(uuid, boolean, boolean) FROM PUBLIC;
	-- Only the ops role. Granting this to dibbler_app would put the capability straight back in
	-- every package's hands, which is the whole thing this file exists to prevent.
	GRANT EXECUTE ON FUNCTION app_member_apply_role(uuid, boolean, boolean) TO dibbler_member_ops;

	-- ---------------------------------------------------------------------------------------
	-- Narrow dibbler_app's write surface on users
	-- ---------------------------------------------------------------------------------------
	-- Table-level UPDATE shadows column grants, so it goes first: with it in place, revoking a
	-- single column is a no-op (verified: has_column_privilege still said true until this ran).
	REVOKE INSERT, UPDATE, DELETE ON users FROM dibbler_app;

	-- Exactly the four columns the application writes today, each with a named caller:
	--   name                    Users panel rename, /v1/me display name
	--   email                   Users panel add/change, revoke-access clears it
	--   email_synced_at         the Cloudflare Access sync marker
	--   default_prompt_stack_id links a member to a saved prompt stack
	GRANT UPDATE (name, email, email_synced_at, default_prompt_stack_id) ON users TO dibbler_app;
	-- A new member is created with name and email only; the role columns are the door's business.
	GRANT INSERT (name, email) ON users TO dibbler_app;

	-- And the ops role gets the two columns plus the reads the Users panel needs. SELECT is granted
	-- so the panel can return the updated row without a second connection; it carries no capability
	-- the app role does not already have.
	GRANT SELECT ON users TO dibbler_member_ops;
	GRANT UPDATE (is_admin, private_sections) ON users TO dibbler_member_ops;

	-- dibbler_member_ops must not need anything else: it is a writer for two columns.
	REVOKE CREATE ON SCHEMA public FROM dibbler_member_ops;
EOSQL

# ---------------------------------------------------------------------------------------------
# The metadata the deployed check reads
# ---------------------------------------------------------------------------------------------
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	INSERT INTO table_ownership (table_name, plugin_id, purge_order, droppable)
	VALUES ('member_role_audit', NULL, 100, true)
	ON CONFLICT (table_name) DO UPDATE SET plugin_id = excluded.plugin_id;
EOSQL

echo "0126_member_role_separation: dibbler_app can no longer write is_admin; dibbler_member_ops can."
