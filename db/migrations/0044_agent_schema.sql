-- Block C of docs/agent-sql.md: the `agent` schema — where the agent creates and evolves its own
-- tables, and the only place it has CREATE (db/migrations/0042_agent_role.sh granted DML on the
-- user-facing core tables but DDL nowhere). Applied by hand, same as 0042/0043:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0044_agent_schema.sql
--
-- Ownership is the boundary (docs/agent-sql.md C.2): the schema is owned by the migration-running
-- superuser (dibbler_admin), NOT by dibbler_agent. The agent gets USAGE (to reach it) and CREATE
-- (to make tables/indexes) but not ownership, so it cannot DROP SCHEMA. Tables it creates inside
-- are owned by the agent, so it can freely ALTER/DROP those.
--
-- dibbler_app is deliberately given NOTHING here: application connections keep their default
-- search_path ("$user", public) and cannot even reference agent objects, so an untrusted agent
-- object can never be resolved on an application query path. Asserted by
-- db/checks/verify_agent_boundary.sql.
create schema if not exists agent;

grant usage, create on schema agent to dibbler_agent;

-- Unqualified names resolve to public first, so an agent table can never silently shadow a core
-- table; agent objects are reached as agent.<name>. Unqualified CREATE therefore fails on public
-- (no CREATE there) and has to be written as `create table agent.<name> (...)`.
alter role dibbler_agent set search_path = public, agent;
