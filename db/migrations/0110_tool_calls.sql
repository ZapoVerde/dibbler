-- One row per tool invocation, so the Usage page can show the tools that llm_calls never sees:
-- web_search, deep_research, notes, lists, calendar, school, IRC, and every other handler.
--
-- Deliberately RLS-exempt, same shape and same reason as llm_calls (0035): the household Usage
-- view needs to sum across members, which a user_id-scoped RLS policy cannot do even from
-- withSystemScope. io/toolUsage.ts applies the user/household scope explicitly in SQL, and the
-- Usage route checks users.is_admin before asking for the household subject. No tool arguments or
-- results are stored — only which tool ran, for whom, how long, and whether it failed — so this
-- table never becomes a second copy of household content.
--
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0110_tool_calls.sql

begin;

create table if not exists tool_calls (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id) on delete cascade,
  tool_name   text not null,
  domain_id   text,
  kind        text not null check (kind in ('chat', 'agent_routine', 'system')),
  task_id     text not null,
  turn_id     text,
  outcome     text not null check (outcome in ('ok', 'error')),
  latency_ms  integer not null check (latency_ms >= 0),
  error       text,
  created_at  timestamptz not null default now()
);

create index if not exists tool_calls_recent on tool_calls (created_at desc);
create index if not exists tool_calls_user_recent on tool_calls (user_id, created_at desc);
create index if not exists tool_calls_name_recent on tool_calls (tool_name, created_at desc);

grant select, insert, update, delete on tool_calls to dibbler_app;

commit;
