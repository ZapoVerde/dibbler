#!/bin/bash
# Block A of docs/agent-sql.md: the separate, deliberately least-privilege Postgres identity the
# agent's own SQL will run as (Block B onwards). This phase creates the role and grants it DML on
# the user-facing, RLS-scoped application tables ONLY.
#
# The hard boundary this file exists to establish: dibbler_agent is granted NOTHING on
# provider_credentials, orchestrator_settings, users or llm_calls (docs/principles.md §12),
# and has NO create privilege on any schema or on the database — so no DDL, no CREATE EXTENSION,
# no route to another database (dblink/postgres_fdw), for Phase A. Table creation is Phase C,
# gated on this boundary passing verification first (db/checks/verify_agent_boundary.sql).
#
# Runs once, on first container start against an empty volume (docker-entrypoint-initdb.d
# convention), exactly like 0001_create_app_role.sh. To apply it to an existing volume, run it by
# hand — the container already carries DIBBLER_AGENT_APP_PASSWORD from docker-compose.yml:
#   docker exec -i dibbler-postgres bash /docker-entrypoint-initdb.d/0042_agent_role.sh
#
# Rollback is DISABLING the feature, not destroying the role: unset DIBBLER_AGENT_APP_PASSWORD
# (and remove it from secrets.enc.env), and both this role's consumer (io/agentDatabase.ts) and
# the app return to their pre-Block-A behavior with no data touched. The role and its grants can
# simply be left in place, dormant. A hard teardown is a deliberate manual action, never run
# automatically:
#   drop owned by dibbler_agent; drop role dibbler_agent;
set -eo pipefail

# Optional feature: a deployment that doesn't want agent SQL simply leaves this unset, and both
# this script and io/agentDatabase.ts stay inert. Skip cleanly rather than creating a role with an
# empty password.
if [ -z "${DIBBLER_AGENT_APP_PASSWORD:-}" ]; then
  echo "0042_agent_role: DIBBLER_AGENT_APP_PASSWORD unset — skipping agent role creation (agent SQL stays off)."
  exit 0
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	DO \$\$
	BEGIN
	  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dibbler_agent') THEN
	    -- NOINHERIT is defense-in-depth: privileges of any role that might be granted to this one
	    -- later are not usable automatically, only via an explicit SET ROLE (which the deployed
	    -- boundary check also asserts is impossible). NOSUPERUSER NOBYPASSRLS is what makes the
	    -- user_scoped RLS policies actually apply to it. NOCREATEDB/NOCREATEROLE keep it from
	    -- touching the database or any role.
	    CREATE ROLE dibbler_agent LOGIN PASSWORD '${DIBBLER_AGENT_APP_PASSWORD}'
	      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
	  END IF;
	END
	\$\$;

	GRANT CONNECT ON DATABASE "$POSTGRES_DB" TO dibbler_agent;

	-- USAGE on public is required for two reasons: the RLS policies call app_current_user_id()
	-- (which lives there), and the granted tables are referenced through it. It grants NO create.
	GRANT USAGE ON SCHEMA public TO dibbler_agent;
	GRANT EXECUTE ON FUNCTION app_current_user_id() TO dibbler_agent;

	-- Explicit allow-list of user-facing, RLS-scoped tables. NEVER "GRANT ... ON ALL TABLES IN
	-- SCHEMA public" — that would sweep in provider_credentials, orchestrator_settings, users and
	-- llm_calls and defeat the whole phase (docs/agent-sql.md review point 1). Internal
	-- bookkeeping tables are excluded too (notion_sync_map, calendar_google_sync_map,
	-- chat_sync_points, chat_chunks, chat_memory_entries) — widening this list is a deliberate
	-- edit, not an accident.
	GRANT SELECT, INSERT, UPDATE, DELETE ON
	  unstructured_notes, recipes_meals, shopping_logs, meal_plan_entries,
	  lists, list_items, notes, folders, chat_sessions, chat_messages,
	  documents, document_chunks, calendar_events, active_timers,
	  scheduled_jobs, notification_logs, prompt_presets
	  TO dibbler_agent;

	-- 0157 renamed household_memory to workspace_memory. A full replay runs this file BEFORE that
	-- rename, but a consolidated initdb runs 0003_install.sql (every SQL migration, 0157 included)
	-- and then this shell step — so a hard-coded name breaks one of the two install paths. Grant
	-- whichever name exists; the table is the same one, and renaming preserves a grant already made.
	DO \$agent_memory_grant\$
	BEGIN
	  IF to_regclass('public.workspace_memory') IS NOT NULL THEN
	    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_memory TO dibbler_agent';
	  ELSIF to_regclass('public.household_memory') IS NOT NULL THEN
	    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON household_memory TO dibbler_agent';
	  ELSE
	    RAISE EXCEPTION '0042_agent_role: neither workspace_memory nor household_memory exists';
	  END IF;
	END
	\$agent_memory_grant\$;

	-- No REFERENCES and no CREATE: foreign keys to app tables and all DDL are deferred
	-- (docs/agent-sql.md §A.4 / Phase C).

	-- Role-level resource bounds, so they cannot be forgotten by a tool handler (docs/agent-sql.md
	-- §A.1/§B). search_path stays public until Phase C adds the agent workspace schema.
	ALTER ROLE dibbler_agent SET statement_timeout = '30s';
	ALTER ROLE dibbler_agent SET lock_timeout = '5s';
	ALTER ROLE dibbler_agent SET idle_in_transaction_session_timeout = '60s';
	ALTER ROLE dibbler_agent SET search_path = public;
EOSQL
