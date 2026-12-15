-- Per-member list sharing (the Lists tab's share modal) — applied by hand, same as 0004-0100:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0102_list_sharing.sql
--
-- A list stays owned by the member who created it. `shared_with` names the individual household
-- members who may see and use it; there is deliberately no "everyone" sentinel, because a new
-- member joining later should not silently inherit access to an old note or list. The share modal
-- writes explicit member ids, and "check all" simply fills every current member.
--
-- What sharing changes, and what it deliberately does not:
--   * Anyone named in lists.shared_with may read the list and its items, add items, tick items,
--     and edit an item (the household list is collaborative by design).
--   * Only the owner may rename/delete the list, change its display settings or section order, or
--     change `shared_with` itself. That is expressed as an owner-only UPDATE/DELETE policy on
--     `lists` — Postgres row-level policies cannot restrict individual columns, so the parent row
--     stays owner-writable and the child rows are where collaboration lives.
--   * A contributor may delete an item they added (`list_items.added_by`), and the list owner may
--     delete any item. Deleting a whole list stays owner-only.
--
-- `list_items.user_id` remains the *list owner*, not the human who typed the item. Keeping the
-- denormalized RLS key aligned with its list is what lets the retention sweeper and the
-- "one list is a unit" model keep working; attribution lives in added_by/completed_by instead.
-- The BEFORE INSERT trigger sets both from the parent list and the request's own
-- app_current_user_id(), so no tool (or future one) has to remember to set them, and a contributor
-- cannot spoof ownership by passing the owner's id. The BEFORE UPDATE trigger pins list_id /
-- user_id / added_by and derives completed_by from the status transition, so a tick records the
-- person who actually ticked it and an untick clears that attribution.
--
-- Existing rows are backfilled added_by = user_id (the owner). completed_by stays null for
-- historical completions: there is no record of who ticked them, and guessing would be worse than
-- an empty attribution.
--
-- The RLS policies are per-command on purpose. A single `for all` policy cannot express "shared
-- members may UPDATE items but not the list row", and the WITH CHECK side must never be widened
-- to `user_id != app_current_user_id()`: that would let one member insert rows owned by another.
-- Read visibility is a subquery through `lists`, whose own policy already permits a shared list,
-- so no policy recursion exists (lists never queries list_items).

alter table lists
  add column if not exists shared_with uuid[] not null default '{}';

alter table list_items
  add column if not exists added_by uuid references users(user_id),
  add column if not exists completed_by uuid references users(user_id);

update list_items set added_by = user_id where added_by is null;

create index if not exists lists_shared_with_idx on lists using gin (shared_with);

comment on column lists.shared_with is
  'Household members (users.user_id) who may read and use this list. Owner-controlled; empty means private.';
comment on column list_items.added_by is
  'The member who added this item (users.user_id). user_id remains the list owner and RLS key.';
comment on column list_items.completed_by is
  'The member who ticked this item. Cleared if the item is returned to pending.';

create or replace function list_items_set_attribution_on_insert() returns trigger
language plpgsql as $$
declare
  list_owner uuid;
  actor uuid := app_current_user_id();
begin
  select l.user_id into list_owner from lists l where l.list_id = new.list_id;
  if list_owner is null then
    raise exception 'list_items: list % does not exist or is not visible', new.list_id;
  end if;

  new.user_id := list_owner;
  new.added_by := coalesce(actor, list_owner);
  return new;
end $$;

create or replace function list_items_pin_facts_on_update() returns trigger
language plpgsql as $$
declare
  actor uuid := app_current_user_id();
begin
  -- The item belongs to its list and to whoever added it. Neither is editable after insert.
  new.list_id := old.list_id;
  new.user_id := old.user_id;
  new.added_by := old.added_by;

  if new.status = 'done' and old.status is distinct from 'done' then
    new.completed_by := actor;
    if new.completed_at is null then
      new.completed_at := now();
    end if;
  elsif new.status = 'pending' then
    new.completed_by := null;
    new.completed_at := null;
  else
    new.completed_by := old.completed_by;
  end if;

  return new;
end $$;

drop trigger if exists list_items_set_attribution_on_insert on list_items;
create trigger list_items_set_attribution_on_insert
  before insert on list_items
  for each row execute function list_items_set_attribution_on_insert();

drop trigger if exists list_items_pin_facts_on_update on list_items;
create trigger list_items_pin_facts_on_update
  before update on list_items
  for each row execute function list_items_pin_facts_on_update();

-- lists: read what you own or what was shared with you; write only what you own.
drop policy if exists user_scoped on lists;
drop policy if exists lists_select on lists;
drop policy if exists lists_insert on lists;
drop policy if exists lists_update on lists;
drop policy if exists lists_delete on lists;

create policy lists_select on lists
  for select
  using (user_id = app_current_user_id() or app_current_user_id() = any(shared_with));

create policy lists_insert on lists
  for insert
  with check (user_id = app_current_user_id());

create policy lists_update on lists
  for update
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

create policy lists_delete on lists
  for delete
  using (user_id = app_current_user_id());

-- list_items: visibility and collaboration follow the parent list. The delete rule is the one
-- exception to "collaboration follows the list": a contributor can remove their own mistake, but
-- not another member's row, and the list owner can remove anything on their list.
drop policy if exists user_scoped on list_items;
drop policy if exists list_items_select on list_items;
drop policy if exists list_items_insert on list_items;
drop policy if exists list_items_update on list_items;
drop policy if exists list_items_delete on list_items;

create policy list_items_select on list_items
  for select
  using (
    exists (
      select 1 from lists l
       where l.list_id = list_items.list_id
         and (l.user_id = app_current_user_id() or app_current_user_id() = any(l.shared_with))
    )
  );

create policy list_items_insert on list_items
  for insert
  with check (
    exists (
      select 1 from lists l
       where l.list_id = list_items.list_id
         and (l.user_id = app_current_user_id() or app_current_user_id() = any(l.shared_with))
    )
  );

create policy list_items_update on list_items
  for update
  using (
    exists (
      select 1 from lists l
       where l.list_id = list_items.list_id
         and (l.user_id = app_current_user_id() or app_current_user_id() = any(l.shared_with))
    )
  )
  with check (
    exists (
      select 1 from lists l
       where l.list_id = list_items.list_id
         and (l.user_id = app_current_user_id() or app_current_user_id() = any(l.shared_with))
    )
  );

create policy list_items_delete on list_items
  for delete
  using (
    added_by = app_current_user_id()
    or exists (
      select 1 from lists l
       where l.list_id = list_items.list_id
         and l.user_id = app_current_user_id()
    )
  );
