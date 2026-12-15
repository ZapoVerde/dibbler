-- Personal checklists that deploy onto the daily brief (the Landing Deck's Today area) on a
-- day-of-week + time-of-day basis, then disappear when their window closes.
--
-- A checklist is a small reusable template ("Wednesday morning"), not a list of one-off tasks:
--   checklists                — the schedule and title
--   checklist_items           — the ordered lines inside it
--   checklist_item_completions — one row per item per occurrence date, so ticking resets to
--                               unchecked on the next occurrence without destroying history
--
-- days_of_week is 0=Sunday .. 6=Saturday; an empty array means every day. start_minute/end_minute
-- are minutes after local midnight (0..1440, end exclusive — 1440 is midnight at the end of the
-- day). A checklist is only "active now" when today's local weekday matches and the local clock is
-- inside [start_minute, end_minute). That computation happens in plugins/checklists' read path,
-- in the checklist's own IANA timezone.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0077_checklists.sql

create table checklists (
  checklist_id uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(user_id),

  title        text not null check (btrim(title) <> ''),

  -- 0=Sunday .. 6=Saturday. Empty means every day.
  days_of_week smallint[] not null default '{}'
                 check (days_of_week <@ array[0,1,2,3,4,5,6]::smallint[]),

  -- Minutes after local midnight; end is exclusive. 1440 means the end of the day.
  start_minute smallint not null default 0 check (start_minute between 0 and 1440),
  end_minute   smallint not null default 1440 check (end_minute between 0 and 1440),

  -- The zone the schedule's weekdays and clock are interpreted in. A household usually has one
  -- value (household_timezone), copied here so a checklist keeps meaning if that setting changes.
  timezone     text not null default 'Australia/Perth',

  -- Paused checklists keep their row and history but never appear on the brief.
  active       boolean not null default true,

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  check (start_minute < end_minute)
);

create index checklists_user_active_idx on checklists (user_id, active);

create table checklist_items (
  item_id      uuid primary key default gen_random_uuid(),
  checklist_id uuid not null references checklists(checklist_id) on delete cascade,
  user_id      uuid not null references users(user_id),

  label        text not null check (btrim(label) <> ''),
  position     integer not null default 0,

  created_at   timestamptz not null default now()
);

create index checklist_items_checklist_idx on checklist_items (checklist_id, position);

-- One completion per item per occurrence. occurrence_date is the checklist's local date on which
-- the item was ticked; the next Wednesday (or the next day for a daily checklist) is a new date,
-- so the checklist naturally starts clean without a cleanup job.
create table checklist_item_completions (
  item_id         uuid not null references checklist_items(item_id) on delete cascade,
  user_id         uuid not null references users(user_id),
  occurrence_date date not null,
  completed_at    timestamptz not null default now(),
  primary key (item_id, occurrence_date)
);

create index checklist_item_completions_user_date_idx
  on checklist_item_completions (user_id, occurrence_date);

do $$
declare
  t text;
begin
  foreach t in array array['checklists', 'checklist_items', 'checklist_item_completions']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists user_scoped on %I', t);
    execute format(
      'create policy user_scoped on %I using (user_id = app_current_user_id()) with check (user_id = app_current_user_id())',
      t
    );
  end loop;
end $$;

grant select, insert, update, delete on checklists, checklist_items, checklist_item_completions to dibbler_app;
