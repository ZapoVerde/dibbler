-- Block B of docs/agent-sql.md: the audit trail for agent SQL (orchestrator/src/tools/runSqlTool.ts).
-- Applied by hand, same as 0042:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0043_sql_audit.sql
--
-- One row per run_sql call, written by the ORCHESTRATOR on its own app-pool connection — never by
-- the agent's SQL connection, and the agent role is granted nothing here — so agent SQL can't
-- read, alter or delete its own audit trail.
--
-- Non-atomic by construction, on purpose (docs/agent-sql.md Block B): the audit write and the
-- agent statement run on different connections. The lifecycle is:
--   'attempted'  inserted and COMMITTED before the statement runs; if this insert fails the tool
--                refuses to execute at all (fail closed)
--   'succeeded' / 'failed'  written after execution, with command/row_count/error/duration_ms
-- A row left at 'attempted' means the outcome write didn't land (logged loudly) — never that a
-- mutation silently vanished, since the committed attempt row is the floor.
create table sql_audit (
  sql_audit_id uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(user_id),
  -- The runTurn/routine task id this call belongs to (principles.md §14) — what makes recovery
  -- targeted rather than guesswork.
  task_id      text not null,
  -- True when the call ran under an agent_routine (unattended), where runSqlTool forces a
  -- read-only transaction.
  unattended   boolean not null default false,
  -- Truncated to a bound by the tool; the full statement is not needed to know what happened.
  statement    text not null,
  status       text not null check (status in ('attempted', 'succeeded', 'failed')),
  command      text,
  row_count    int,
  duration_ms  int,
  error        text,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index sql_audit_by_user_created on sql_audit (user_id, created_at desc);
create index sql_audit_unfinished on sql_audit (created_at) where status = 'attempted';

alter table sql_audit enable row level security;
alter table sql_audit force row level security;
create policy user_scoped on sql_audit using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

-- dibbler_app writes it (via withUserScope, so the RLS policy is satisfied). Deliberately NOT
-- granted to dibbler_agent — see the file header.
grant select, insert, update, delete on sql_audit to dibbler_app;
