-- Proves the agent identity's permission boundary (docs/agent-sql.md Block A) against the real
-- database. Every assertion is labelled [ALLOW] (an authorized operation must succeed) or [DENY]
-- (an unauthorized one must fail) — both halves matter: a DENY-only script would pass just as
-- happily against a role with no grants at all.
--
-- Run as the SUPERUSER (dibbler_admin), not as dibbler_app: this script inserts fixture rows,
-- then SET ROLE dibbler_agent for the assertions. After SET ROLE the session is non-superuser
-- and NOBYPASSRLS, so ordinary grants AND the user_scoped RLS policies apply exactly as they do
-- at runtime. dibbler_app is deliberately not a member of dibbler_agent and so cannot SET ROLE
-- to it; the superuser can, which is why the superuser is the required run-as here.
--
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler -f /checks/verify_agent_boundary.sql
--
-- One transaction, rolled back at the end — safe against a live database, no cleanup step.

begin;

-- Fixtures, inserted as superuser (setup, not the test — a superuser bypasses RLS by design).
insert into users (user_id, name) values
  ('11111111-1111-1111-1111-111111111111', 'Agent Boundary Alice'),
  ('22222222-2222-2222-2222-222222222222', 'Agent Boundary Bob')
on conflict (user_id) do nothing;

-- Become the agent identity for everything below.
set local role dibbler_agent;

do $$
begin
  if current_user <> 'dibbler_agent' then
    raise exception 'BOUNDARY FAILURE: current_user is % after set role', current_user;
  end if;
  raise notice 'ok [ALLOW]: session runs as dibbler_agent';
end $$;

-- DENY: no role membership that could smuggle in extra privileges, and no ownership of app tables.
do $$
declare
  owner_name text;
begin
  if pg_has_role('dibbler_agent', 'dibbler_app', 'member') then
    raise exception 'BOUNDARY FAILURE: dibbler_agent is a member of dibbler_app';
  end if;
  if pg_has_role('dibbler_agent', 'dibbler_admin', 'member') then
    raise exception 'BOUNDARY FAILURE: dibbler_agent is a member of dibbler_admin';
  end if;
  select pg_get_userbyid(relowner) into owner_name from pg_class where oid = 'recipes_meals'::regclass;
  if owner_name = 'dibbler_agent' then
    raise exception 'BOUNDARY FAILURE: dibbler_agent owns recipes_meals';
  end if;
  raise notice 'ok [DENY]: no role membership; app tables owned by %', owner_name;
end $$;

-- DENY: the secret/system tables are unreadable.
do $$
declare
  did boolean;
begin
  did := false;
  begin perform count(*) from provider_credentials; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: provider_credentials was readable'; end if;

  did := false;
  begin perform count(*) from orchestrator_settings; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: orchestrator_settings was readable'; end if;

  did := false;
  begin perform count(*) from users; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: users was readable'; end if;

  did := false;
  begin perform count(*) from llm_calls; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: llm_calls was readable'; end if;

  raise notice 'ok [DENY]: provider_credentials/orchestrator_settings/users/llm_calls all denied';
end $$;

-- DENY: the agent cannot read or write its own audit trail (db/migrations/0043_sql_audit.sql).
do $$
declare
  did boolean;
begin
  if to_regclass('sql_audit') is null then
    raise exception 'BOUNDARY CHECK ERROR: sql_audit missing — apply 0043_sql_audit.sql first';
  end if;

  did := false;
  begin perform count(*) from sql_audit; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: sql_audit was readable by the agent'; end if;

  did := false;
  begin
    insert into sql_audit (user_id, task_id, statement, status)
      values ('11111111-1111-1111-1111-111111111111', 'probe', 'select 1', 'attempted');
    did := true;
  exception when others then did := false;
  end;
  if did then raise exception 'BOUNDARY FAILURE: sql_audit was writable by the agent'; end if;

  raise notice 'ok [DENY]: sql_audit is neither readable nor writable by the agent';
end $$;

-- ALLOW: as Alice, the granted tables are usable and RLS scopes reads to her own rows.
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';

do $$
declare
  n int;
begin
  perform count(*) from lists;  -- must not raise: the grant is real

  -- The Habits/Goals tables were added after 0042's allow-list; 0100 grants them. Prove the
  -- quote deck the Urge tab reads is actually usable, and that the two neighbours are too.
  perform count(*) from goals;
  perform count(*) from postmortems;
  insert into quotes (user_id, line, kind)
    values ('11111111-1111-1111-1111-111111111111', 'agent boundary quote', 'quote');
  select count(*) into n from quotes where line = 'agent boundary quote';
  if n <> 1 then raise exception 'BOUNDARY FAILURE: own quote not visible after insert (got %)', n; end if;
  update quotes set punch_count = punch_count + 1 where line = 'agent boundary quote';
  delete from quotes where line = 'agent boundary quote';

  insert into unstructured_notes (user_id, raw_text)
    values ('11111111-1111-1111-1111-111111111111', 'agent boundary fixture');

  select count(*) into n from unstructured_notes where raw_text = 'agent boundary fixture';
  if n <> 1 then raise exception 'BOUNDARY FAILURE: own row not visible after insert (got %)', n; end if;

  update unstructured_notes set raw_text = 'agent boundary fixture v2' where raw_text = 'agent boundary fixture';

  delete from unstructured_notes where raw_text = 'agent boundary fixture v2';

  raise notice 'ok [ALLOW]: insert/select/update/delete on own rows in a granted table';
end $$;

-- DENY, per-user: switch to Bob. Alice's rows are invisible and unwritable.
set local app.current_user_id = '22222222-2222-2222-2222-222222222222';

do $$
declare
  n int;
begin
  select count(*) into n from unstructured_notes where user_id = '11111111-1111-1111-1111-111111111111';
  if n <> 0 then raise exception 'BOUNDARY FAILURE: cross-user read returned % row(s)', n; end if;
  raise notice 'ok [DENY]: cross-user read returns 0 rows (RLS)';
end $$;

do $$
declare
  did boolean := false;
begin
  begin
    insert into unstructured_notes (user_id, raw_text)
      values ('11111111-1111-1111-1111-111111111111', 'spoofed');
    did := true;
  exception when others then
    did := false;
  end;
  if did then raise exception 'BOUNDARY FAILURE: cross-user insert succeeded'; end if;
  raise notice 'ok [DENY]: cross-user insert rejected (RLS WITH CHECK)';
end $$;

-- DENY: DDL, grants, role escalation, file reads and extension creation.
do $$
declare
  did boolean;
begin
  did := false;
  begin execute 'alter table recipes_meals add column agent_probe int'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: altered recipes_meals'; end if;

  did := false;
  begin execute 'alter table recipes_meals disable row level security'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: disabled RLS on recipes_meals'; end if;

  did := false;
  begin execute 'create table public.agent_boundary_probe (i int)'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: created a table in public'; end if;

  -- Postgres does NOT error on a GRANT attempted by a non-owner: it emits "no privileges were
  -- granted" as a WARNING and no-ops, so the statement-outcome probe above can't be used here.
  -- Assert the capability directly instead.
  if has_table_privilege('dibbler_agent', 'recipes_meals', 'SELECT WITH GRANT OPTION') then
    raise exception 'BOUNDARY FAILURE: dibbler_agent holds grant option on recipes_meals';
  end if;

  did := false;
  begin execute 'alter role dibbler_agent superuser'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: granted itself superuser'; end if;

  did := false;
  begin perform pg_read_file('/etc/passwd'); did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: read a server file'; end if;

  did := false;
  begin execute 'create extension dblink'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: created extension dblink'; end if;

  raise notice 'ok [DENY]: DDL, grants, role escalation, file read and extension creation all denied';
end $$;

-- Block C (docs/agent-sql.md): the agent owns its tables in the `agent` schema and may create,
-- alter and index them there, while application-managed structure stays denied by ownership.
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'agent') then
    raise exception 'BOUNDARY CHECK ERROR: schema agent missing — apply 0044_agent_schema.sql first';
  end if;
end $$;

do $$
declare
  n int;
begin
  execute 'create table agent.boundary_probe (id uuid primary key default gen_random_uuid(), label text)';
  execute 'create index boundary_probe_label_idx on agent.boundary_probe (label)';
  execute 'alter table agent.boundary_probe add column qty int';
  execute 'insert into agent.boundary_probe (label, qty) values (''a'', 1)';
  execute 'create table agent.boundary_probe2 (id uuid primary key, probe_id uuid references agent.boundary_probe(id))';
  select count(*) into n from agent.boundary_probe;
  if n <> 1 then raise exception 'BOUNDARY FAILURE: agent table not usable (count=%)', n; end if;
  raise notice 'ok [ALLOW]: agent can create/alter/index its own tables in schema agent';
end $$;

do $$
declare
  did boolean;
begin
  did := false;
  begin execute 'create index on public.recipes_meals (meal_name)'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: created an index on a core table'; end if;

  did := false;
  begin execute 'create table agent.fk_probe (id uuid primary key, r uuid references public.recipes_meals(recipe_id))'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: created an FK to a core table'; end if;

  did := false;
  begin execute 'drop schema agent'; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: dropped the agent schema'; end if;

  raise notice 'ok [DENY]: index/FK on core tables and DROP SCHEMA agent all denied';
end $$;

-- Application connections must not reach agent objects at all (docs/agent-sql.md C.2).
reset role;
set local role dibbler_app;
do $$
declare
  did boolean;
begin
  if has_schema_privilege(current_user, 'agent', 'USAGE') then
    raise exception 'BOUNDARY FAILURE: dibbler_app has USAGE on schema agent';
  end if;
  if current_setting('search_path') like '%agent%' then
    raise exception 'BOUNDARY FAILURE: dibbler_app search_path resolves agent (%)', current_setting('search_path');
  end if;
  did := false;
  begin perform count(*) from agent.boundary_probe; did := true; exception when others then did := false; end;
  if did then raise exception 'BOUNDARY FAILURE: dibbler_app read an agent table'; end if;
  raise notice 'ok [DENY]: dibbler_app cannot resolve or read agent objects (search_path=%)', current_setting('search_path');
end $$;
reset role;

rollback;
