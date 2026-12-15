-- Ordered prompt stacks: a named, user-authored list of context slots that Dibbler assembles in
-- order for a chat turn. Apply by hand against an existing database:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0049_prompt_stacks.sql
--
-- This is the Dibbler adaptation of the proven BigImagine Prompt Stack: slots are ordered once by
-- the user and never reordered at runtime. A marker slot pulls one known context source (date,
-- system, household memory, chat memory, recent history); a custom slot is literal text. The
-- assembler is a pure function (orchestrator/src/util/assemblePromptStack.ts), so it never reads
-- this table itself — the server-side resolver loads the rows and hands them in.
--
-- Slots are a child table rather than one jsonb array so ordering is a real SQL column and a
-- future preview/admin surface can query a preset directly. The plugin still moves a whole ordered
-- array in and out, same "whole small object at a time" shape prompt_presets already uses.
--
-- Built-ins are owned by a fixed system user so the read-side RLS policy can expose them to every
-- user while no real user can edit or delete them. This mirrors BigImagine's own builtin shape.

create table if not exists prompt_stacks (
  stack_id   uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(user_id),
  name       text not null,
  is_builtin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists prompt_stacks_by_user_updated on prompt_stacks (user_id, updated_at desc);

create table if not exists prompt_stack_slots (
  slot_id        uuid primary key default gen_random_uuid(),
  stack_id       uuid not null references prompt_stacks(stack_id) on delete cascade,
  position       integer not null,
  slot_type      text not null check (slot_type in ('marker', 'custom')),
  -- Required for a marker slot; null for a custom slot. An open text vocabulary (like BigImagine's
  -- context_stack_slots) so adding a marker is additive, not a migration.
  marker_key     text,
  enabled        boolean not null default true,
  label          text,
  tag_enabled    boolean not null default false,
  group_name     text,
  -- Required for a custom slot; null for a marker slot. Custom slots are always system/context
  -- text in this first version — role-bearing custom blocks would need their own message lane and
  -- would break the one-system-block portability this stack is built around.
  custom_content text,
  constraint prompt_stack_slots_shape check (
    (slot_type = 'marker' and marker_key is not null and custom_content is null) or
    (slot_type = 'custom' and marker_key is null and custom_content is not null)
  )
);
create unique index if not exists prompt_stack_slots_stack_position on prompt_stack_slots (stack_id, position);

alter table prompt_stacks enable row level security;
alter table prompt_stacks force row level security;
create policy select_own_or_builtin on prompt_stacks
  for select using (user_id = app_current_user_id() or is_builtin = true);
create policy insert_own on prompt_stacks
  for insert with check (user_id = app_current_user_id());
create policy update_own on prompt_stacks
  for update using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());
create policy delete_own on prompt_stacks
  for delete using (user_id = app_current_user_id());

alter table prompt_stack_slots enable row level security;
alter table prompt_stack_slots force row level security;
create policy select_own_or_builtin on prompt_stack_slots
  for select using (
    exists (
      select 1 from prompt_stacks p
      where p.stack_id = prompt_stack_slots.stack_id
        and (p.user_id = app_current_user_id() or p.is_builtin = true)
    )
  );
create policy insert_own on prompt_stack_slots
  for insert with check (
    exists (select 1 from prompt_stacks p where p.stack_id = prompt_stack_slots.stack_id and p.user_id = app_current_user_id())
  );
create policy update_own on prompt_stack_slots
  for update
  using (exists (select 1 from prompt_stacks p where p.stack_id = prompt_stack_slots.stack_id and p.user_id = app_current_user_id()))
  with check (exists (select 1 from prompt_stacks p where p.stack_id = prompt_stack_slots.stack_id and p.user_id = app_current_user_id()));
create policy delete_own on prompt_stack_slots
  for delete using (exists (select 1 from prompt_stacks p where p.stack_id = prompt_stack_slots.stack_id and p.user_id = app_current_user_id()));

grant select, insert, update, delete on prompt_stacks, prompt_stack_slots to dibbler_app;

-- A chat's selected stack. on delete set null, same shape as every other selector on
-- chat_sessions: deleting a stack must never take a chat down with it.
alter table chat_sessions
  add column if not exists prompt_stack_id uuid references prompt_stacks(stack_id) on delete set null;

-- The user's chosen default for new chats. Lives on users rather than as an is_default flag on
-- prompt_stacks for the same reason BigImagine's default_context_stack_preset_id does: a builtin
-- row is shared, so flagging it would make one user's default every user's default. on delete set
-- null clears a default silently when its stack is deleted.
alter table users
  add column if not exists default_prompt_stack_id uuid references prompt_stacks(stack_id) on delete set null;

-- Shipped built-ins. They intentionally cover the whole context construction, including date and
-- recent history, so the editor's default view matches what the model actually receives.
do $$
declare
  system_user_id uuid := '00000000-0000-0000-0000-000000000000';
  standard_stack_id uuid;
  minimal_stack_id uuid;
begin
  if not exists (select 1 from users where user_id = system_user_id) then
    insert into users (user_id, name) values (system_user_id, 'system');
  end if;

  if not exists (
    select 1 from prompt_stacks where user_id = system_user_id and name = 'Standard' and is_builtin = true
  ) then
    insert into prompt_stacks (user_id, name, is_builtin)
    values (system_user_id, 'Standard', true)
    returning stack_id into standard_stack_id;

    insert into prompt_stack_slots (stack_id, position, slot_type, marker_key)
    values
      (standard_stack_id, 0, 'marker', 'date'),
      (standard_stack_id, 1, 'marker', 'system'),
      (standard_stack_id, 2, 'marker', 'household_memory'),
      (standard_stack_id, 3, 'marker', 'chat_memory'),
      (standard_stack_id, 4, 'marker', 'recent_history');
  end if;

  if not exists (
    select 1 from prompt_stacks where user_id = system_user_id and name = 'Minimal' and is_builtin = true
  ) then
    insert into prompt_stacks (user_id, name, is_builtin)
    values (system_user_id, 'Minimal', true)
    returning stack_id into minimal_stack_id;

    insert into prompt_stack_slots (stack_id, position, slot_type, marker_key)
    values
      (minimal_stack_id, 0, 'marker', 'date'),
      (minimal_stack_id, 1, 'marker', 'system'),
      (minimal_stack_id, 2, 'marker', 'recent_history');
  end if;
end $$;
