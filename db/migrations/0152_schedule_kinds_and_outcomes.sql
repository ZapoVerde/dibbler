-- Two gaps in scheduled_jobs, both found by asking "why didn't my 7am briefing run, and can it run
-- on Mondays instead of every day?".
--
-- 1. SCHEDULE KINDS. 'once' and 'daily' were the whole vocabulary (0032). A weekly review, an
--    every-six-hours sweep, and "first of the month" all needed something, and the cheapest honest
--    answer is the vocabulary everyone already knows: standard five-field cron, plus a separate
--    interval kind for a fixed cadence cron cannot express cleanly (`*/360` is not a thing).
--    Arithmetic lives in orchestrator/src/util/cronSchedule.ts; the parsing decisions (Vixie
--    either/or dom/dow rule, a DST-skipped wall clock is skipped rather than invented) are
--    documented and verified there, not here.
--
--    `next_run_at` remains the single source of truth for "when does this fire next" — a cron or
--    interval job stores its computed next instant there exactly like 'daily' does, so the
--    dispatcher's claim query is unchanged and a job that fires never depends on re-deriving its
--    own schedule correctly on the read path.
--
-- 2. WHY A RUN DIDN'T HAPPEN. Until now a job that failed left one server log line and, for a
--    budget refusal, an llm_calls row. "My briefing stopped two weeks ago" was answerable only by
--    grepping orchestrator.log. last_outcome/last_output/retry_at/run_count make it a property of
--    the row, the same "state plus reason" shape capped_reason already established.
--
--    retry_at is deliberately separate from next_run_at: a failed run keeps its place in the
--    schedule (next_run_at already advanced) and gets one bounded retry on a backoff, so a provider
--    blip at 07:00 does not silently cost the household the whole day. A routine that fails every
--    time backs off rather than re-billing on every tick — the same failure class OpenCode's
--    automations handle with their own retry_at.
--
-- expires_at is optional and null by default: a "remind me to check the oven" routine should stop
-- asking eventually without anyone remembering to cancel it.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0152_schedule_kinds_and_outcomes.sql
-- Or: db/migrate.sh apply

begin;

alter table scheduled_jobs
  add column cron_expression text,
  add column interval_seconds int,
  add column last_outcome text,
  add column last_output text,
  add column retry_at timestamptz,
  add column expires_at timestamptz,
  add column run_count int not null default 0,
  add column failed_count int not null default 0;

alter table scheduled_jobs drop constraint scheduled_jobs_schedule_kind_check;
alter table scheduled_jobs add constraint scheduled_jobs_schedule_kind_check
  check (schedule_kind in ('once', 'daily', 'cron', 'interval'));

-- Exactly the field its kind needs, and no others. A 'cron' row carrying a stale time_of_day would
-- be a second, ignored answer to "when does this fire" — the kind this CHECK exists to prevent.
alter table scheduled_jobs drop constraint scheduled_jobs_kind_fields;
alter table scheduled_jobs add constraint scheduled_jobs_kind_fields check (
  (schedule_kind = 'once'     and time_of_day is null and cron_expression is null and interval_seconds is null) or
  (schedule_kind = 'daily'    and time_of_day is not null and cron_expression is null and interval_seconds is null) or
  (schedule_kind = 'cron'     and cron_expression is not null and time_of_day is null and interval_seconds is null) or
  (schedule_kind = 'interval' and interval_seconds is not null and time_of_day is null and cron_expression is null)
);

alter table scheduled_jobs add constraint scheduled_jobs_interval_positive
  check (interval_seconds is null or interval_seconds >= 60);

alter table scheduled_jobs add constraint scheduled_jobs_last_outcome_check
  check (last_outcome is null or last_outcome in ('fired', 'late', 'skipped', 'failed', 'expired'));

-- A paused job is one the scheduler itself stopped after repeated failures, so it can be told apart
-- from a person cancelling it (and from a budget trip, which already has 'capped'). Without this the
-- only honest options were "keep failing forever" or "silently look cancelled".
alter table scheduled_jobs drop constraint scheduled_jobs_status_check;
alter table scheduled_jobs add constraint scheduled_jobs_status_check
  check (status in ('active', 'completed', 'cancelled', 'capped', 'paused'));

comment on column scheduled_jobs.cron_expression is
  'Standard five-field cron (minute hour day-of-month month day-of-week), evaluated in this row''s timezone. Required when schedule_kind is cron.';
comment on column scheduled_jobs.interval_seconds is
  'Fixed cadence in seconds, phase-preserving: a missed slot is skipped, never burst on catch-up. Required when schedule_kind is interval.';
comment on column scheduled_jobs.last_outcome is
  'Why the last firing did or did not run: fired, late (fired after its slot), skipped, failed, expired. Null until the first attempt.';
comment on column scheduled_jobs.last_output is
  'The failure or pause reason shown next to last_outcome, so "it stopped" is answerable without reading the server log.';
comment on column scheduled_jobs.retry_at is
  'One bounded retry after a failed run, on a backoff. Separate from next_run_at, which keeps its place in the schedule.';
comment on column scheduled_jobs.expires_at is
  'Optional: the instant this job stops being due, whether or not it succeeded before then.';
comment on column scheduled_jobs.run_count is
  'How many times this job has actually fired, including failures.';
comment on column scheduled_jobs.failed_count is
  'Consecutive failed runs. Reset on success; it is what pause-after-N-failures and the retry backoff are measured from.';

commit;
