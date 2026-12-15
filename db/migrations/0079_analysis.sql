-- Charts and analysis artifacts.
--
-- Two tables, both user-scoped RLS like every other household surface:
--
--   analysis_artifacts — bytes produced by the Python analysis sandbox (a chart SVG/PNG, a CSV,
--                        a PDF). The chat never links a filesystem path; it links
--                        `artifact://<artifact_id>` and the orchestrator serves the bytes through
--                        an authenticated route. Bytes are capped in the tool, not here, so a
--                        future producer can raise the cap without a migration.
--
--   python_runs       — one row per run_python call: the code, the SQL that fed it, the outcome.
--                        The Python sandbox has no database credentials and no audit surface of
--                        its own, so this is the only record of what was executed and on whose
--                        behalf. Same shape as sql_audit (0043) for the same reason.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0079_analysis.sql

create table analysis_artifacts (
  artifact_id uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id),
  -- Nullable: a report or a scheduled routine can produce an artifact outside a chat.
  chat_id     uuid references chat_sessions(chat_id) on delete cascade,

  filename    text not null check (btrim(filename) <> ''),
  mime_type   text not null check (btrim(mime_type) <> ''),
  bytes       bytea not null,
  byte_size   integer not null check (byte_size >= 0 and byte_size = octet_length(bytes)),

  created_at  timestamptz not null default now(),
  -- Not enforced by a timer; a read that finds an expired row may treat it as gone, and a later
  -- cleanup can delete in bulk. The 30-day default matches chat thumbnails (0046) — artifacts are
  -- a convenience, not the canonical record.
  expires_at  timestamptz not null default (now() + interval '30 days')
);

create index analysis_artifacts_by_user on analysis_artifacts (user_id, created_at desc);
create index analysis_artifacts_by_chat on analysis_artifacts (chat_id, created_at desc);
create index analysis_artifacts_expiry on analysis_artifacts (expires_at);

alter table analysis_artifacts enable row level security;
alter table analysis_artifacts force row level security;
create policy user_scoped on analysis_artifacts
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());
grant select, insert, delete on analysis_artifacts to dibbler_app;

create table python_runs (
  run_id      uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id),
  chat_id     uuid references chat_sessions(chat_id) on delete set null,

  -- The runTurn / routine task id this run belongs to (principles.md §14), so a scheduled
  -- analysis can be traced back to the routine that produced it.
  task_id     text not null,
  -- The generated program and the read-only query that fed it. Bounded by the tool before insert;
  -- this is an audit record, not a replayable notebook.
  code        text not null,
  sql         text,

  -- Same lifecycle as sql_audit (0043): 'attempted' is committed before anything runs, so a
  -- crash leaves evidence that a run started. A row stuck at 'attempted' means the outcome write
  -- did not land, never that nothing happened.
  status      text not null check (status in ('attempted', 'succeeded', 'failed', 'timeout')),
  duration_ms integer,
  error       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);

create index python_runs_by_user on python_runs (user_id, created_at desc);
create index python_runs_by_task on python_runs (task_id, created_at desc);

alter table python_runs enable row level security;
alter table python_runs force row level security;
create policy user_scoped on python_runs
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

-- update is required, not optional: the attempt row is written before the run and its outcome is
-- written after, on a second connection. Without it every run would sit at 'attempted'.
-- delete matches 0002's default privileges (which already grant it on every new public table) and
-- is what an expiry sweep needs; nothing in the app deletes an audit row.
grant select, insert, update, delete on python_runs to dibbler_app;
