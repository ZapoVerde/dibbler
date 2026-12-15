#!/bin/bash
# Creates the two optional roles that GRANT statements inside 0003_install.sql name, BEFORE
# that file runs. In the hundred-file stream the roles were created mid-sequence (0042 for
# dibbler_agent, 0126 for dibbler_member_ops); with the schema consolidated into one file,
# creation has to come first or the first grant fails against a role that does not exist yet.
#
# The guards and the skip-when-unset behaviour are lifted from those two migrations, so an
# install without agent SQL behaves exactly as it did before. 0042 and 0126 still run later,
# in their filename positions, for their grants — their own IF NOT EXISTS creation no-ops.
#
# Runs once, on first container start against an empty data volume, exactly like
# 0001_create_app_role.sh beside it.
set -eo pipefail

# Same optional-feature skip as 0042_agent_role.sh: no password, no role, and io/agentDatabase.ts
# stays inert. The grants inside 0003_install.sql that name dibbler_agent are conditional on
# the role existing (0100's pattern), or the deployment sets the password — which the install
# guide requires for exactly this reason.
if [ -n "${DIBBLER_AGENT_APP_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	DO \$\$
	BEGIN
	  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dibbler_agent') THEN
	    CREATE ROLE dibbler_agent LOGIN PASSWORD '${DIBBLER_AGENT_APP_PASSWORD}'
	      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
	  END IF;
	END
	\$\$;
EOSQL
else
  echo "0002_create_agent_roles: DIBBLER_AGENT_APP_PASSWORD unset — skipping agent role creation (agent SQL stays off)."
fi

# NOLOGIN, no password: the member-ops role's password is set by scripts/member-role-password.sh
# on every deploy (0126's reasoning — schema and secret have different lifetimes).
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	DO \$\$
	BEGIN
	  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dibbler_member_ops') THEN
	    CREATE ROLE dibbler_member_ops NOLOGIN
	      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
	  END IF;
	END
	\$\$;
EOSQL
