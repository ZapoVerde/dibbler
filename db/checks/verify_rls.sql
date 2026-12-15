-- Proves RLS actually denies cross-user access, per principles.md §4 and the Phase 1
-- build-order requirement ("must be provably correct before anything is built on top of it").
--
-- Run against the running stack, as the app role (NOT the superuser — RLS doesn't apply to
-- superusers, so testing as dibbler_admin would prove nothing):
--   psql -h localhost -U dibbler_app -d dibbler -f db/checks/verify_rls.sql
--
-- Everything happens inside one rolled-back transaction, so it's safe to run against a real
-- database with no cleanup step and no risk of leaving test rows behind.

begin;

insert into users (user_id, name) values
  ('11111111-1111-1111-1111-111111111111', 'Alice'),
  ('22222222-2222-2222-2222-222222222222', 'Bob')
on conflict do nothing;

set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
insert into unstructured_notes (user_id, raw_text)
  values ('11111111-1111-1111-1111-111111111111', 'Alice''s private note');

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
insert into unstructured_notes (user_id, raw_text)
  values ('22222222-2222-2222-2222-222222222222', 'Bob''s private note');

-- As Bob: Alice's row must be invisible to a plain SELECT.
do $$
declare
  leaked_count int;
begin
  select count(*) into leaked_count from unstructured_notes where raw_text like 'Alice%';
  if leaked_count > 0 then
    raise exception 'RLS FAILURE: Bob''s session can see % of Alice''s row(s)', leaked_count;
  end if;
  raise notice 'RLS OK: cross-user read returned 0 rows';
end $$;

-- As Bob: inserting a row that claims to be Alice's must be rejected by the WITH CHECK clause.
do $$
declare
  did_insert boolean := false;
begin
  begin
    insert into unstructured_notes (user_id, raw_text)
      values ('11111111-1111-1111-1111-111111111111', 'Bob spoofing Alice');
    did_insert := true;
  exception
    when others then
      did_insert := false;
  end;

  if did_insert then
    raise exception 'RLS FAILURE: Bob was able to insert a row claiming to be Alice''s';
  end if;
  raise notice 'RLS OK: cross-user write correctly rejected';
end $$;

-- user_credentials is the per-user secret store (GitHub PAT, migration 0074) — a leak here is
-- worse than a note leak, so it gets the same two-way check explicitly rather than leaning on
-- the representative table above.
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
insert into user_credentials (user_id, name, ciphertext)
  values ('11111111-1111-1111-1111-111111111111', 'github_token', 'alice-github-ciphertext');

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
do $$
declare
  leaked_count int;
begin
  select count(*) into leaked_count from user_credentials where ciphertext = 'alice-github-ciphertext';
  if leaked_count > 0 then
    raise exception 'RLS FAILURE: Bob''s session can see % of Alice''s GitHub token row(s)', leaked_count;
  end if;
  raise notice 'RLS OK: cross-user read of user_credentials returned 0 rows';
end $$;

do $$
declare
  did_insert boolean := false;
begin
  begin
    insert into user_credentials (user_id, name, ciphertext)
      values ('11111111-1111-1111-1111-111111111111', 'github_token', 'bob-spoofed-ciphertext');
    did_insert := true;
  exception
    when others then
      did_insert := false;
  end;

  if did_insert then
    raise exception 'RLS FAILURE: Bob was able to write a credential claiming to be Alice''s';
  end if;
  raise notice 'RLS OK: cross-user write to user_credentials correctly rejected';
end $$;

-- user_github_settings is the per-user GitHub write switch (migration 0083). It is not a secret,
-- but a cross-user leak would turn on writes against someone else's token, so it gets the same
-- two-way check rather than leaning on the representative table above.
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
insert into user_github_settings (user_id, write_enabled)
  values ('11111111-1111-1111-1111-111111111111', true);

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
do $$
declare
  leaked_count int;
begin
  select count(*) into leaked_count
    from user_github_settings
   where user_id = '11111111-1111-1111-1111-111111111111' and write_enabled = true;
  if leaked_count > 0 then
    raise exception 'RLS FAILURE: Bob''s session can see % of Alice''s GitHub write setting row(s)', leaked_count;
  end if;
  raise notice 'RLS OK: cross-user read of user_github_settings returned 0 rows';
end $$;

do $$
declare
  affected int;
begin
  update user_github_settings set write_enabled = false
   where user_id = '11111111-1111-1111-1111-111111111111';
  get diagnostics affected = row_count;
  if affected > 0 then
    raise exception 'RLS FAILURE: Bob was able to change Alice''s GitHub write switch';
  end if;
  raise notice 'RLS OK: cross-user write to user_github_settings correctly rejected';
end $$;

-- products/product_aliases (migration 0075) carry each household member's shopping vocabulary.
-- They are not secrets, but a leak still exposes one person's list, so the same two-way check.
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
insert into products (user_id, name, buying_unit)
  values ('11111111-1111-1111-1111-111111111111', 'alice-garlic', 'bulb');
insert into product_aliases (product_id, user_id, alias)
  select product_id, user_id, 'alice-garlic-alias'
    from products where user_id = '11111111-1111-1111-1111-111111111111' and name = 'alice-garlic';

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
do $$
declare
  leaked_count int;
begin
  select count(*) into leaked_count from products where name = 'alice-garlic';
  if leaked_count > 0 then
    raise exception 'RLS FAILURE: Bob''s session can see % of Alice''s product row(s)', leaked_count;
  end if;
  select count(*) into leaked_count from product_aliases where alias = 'alice-garlic-alias';
  if leaked_count > 0 then
    raise exception 'RLS FAILURE: Bob''s session can see % of Alice''s product alias row(s)', leaked_count;
  end if;
  raise notice 'RLS OK: cross-user read of products/product_aliases returned 0 rows';
end $$;

do $$
declare
  did_insert boolean := false;
begin
  begin
    insert into products (user_id, name, buying_unit)
      values ('11111111-1111-1111-1111-111111111111', 'bob-spoofed-product', 'each');
    did_insert := true;
  exception
    when others then
      did_insert := false;
  end;

  if did_insert then
    raise exception 'RLS FAILURE: Bob was able to write a product claiming to be Alice''s';
  end if;
  raise notice 'RLS OK: cross-user write to products correctly rejected';
end $$;

-- lists / list_items per-member sharing (migration 0102). Proves the shared row is visible and
-- collaborative for the named member, while ownership (the list row, deletion of someone else's
-- item, and the attribution/owner columns) stays closed. Fixed list ids let Bob target the private
-- list directly, so "hidden by RLS" is not confused with "the SELECT returned no rows".
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
insert into lists (list_id, user_id, name, shared_with) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'Alice shared bike list', array['22222222-2222-2222-2222-222222222222']::uuid[]),
  ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111',
   'Alice private list', '{}'::uuid[]);

insert into list_items (list_id, user_id, item_name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'brake bleeding tool'),
  ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'private item');

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
do $$
declare
  visible_shared int;
  visible_private int;
  leaked_items int;
  affected int;
  row_owner uuid;
  row_added_by uuid;
  row_completed_by uuid;
  did_insert boolean := false;
begin
  select count(*) into visible_shared from lists
   where list_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  select count(*) into visible_private from lists
   where list_id = 'aaaaaaaa-0000-0000-0000-000000000002';
  select count(*) into leaked_items from list_items where item_name = 'private item';
  if visible_shared <> 1 then
    raise exception 'RLS FAILURE: Bob cannot see the list Alice shared with him';
  end if;
  if visible_private <> 0 or leaked_items <> 0 then
    raise exception 'RLS FAILURE: Bob can see Alice''s private list or its item';
  end if;
  raise notice 'RLS OK: shared list visible, private list invisible';

  -- Collaboration: Bob adds to the shared list. The trigger makes the list the owner and Bob the
  -- attribution, regardless of the user_id the caller supplied.
  insert into list_items (list_id, user_id, item_name)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Bob added');
  select li.user_id, li.added_by into row_owner, row_added_by
    from list_items li where li.item_name = 'Bob added';
  if row_owner <> '11111111-1111-1111-1111-111111111111'::uuid then
    raise exception 'RLS FAILURE: a contributor''s item was not owned by the list owner';
  end if;
  if row_added_by <> '22222222-2222-2222-2222-222222222222'::uuid then
    raise exception 'RLS FAILURE: a contributor''s item was not attributed to them';
  end if;
  raise notice 'RLS OK: shared member can add an item, owned by the list, attributed to the adder';

  -- Ticking someone else's item is allowed and records the ticker.
  update list_items set status = 'done', completed_at = now()
   where item_name = 'brake bleeding tool';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'RLS FAILURE: a shared member could not tick an item on the shared list';
  end if;
  select completed_by into row_completed_by from list_items where item_name = 'brake bleeding tool';
  if row_completed_by <> '22222222-2222-2222-2222-222222222222'::uuid then
    raise exception 'RLS FAILURE: completing an item did not record the ticker';
  end if;
  raise notice 'RLS OK: shared member can tick an item and is recorded as the ticker';

  -- Attribution/ownership columns are pinned by the trigger even when the caller sends new ones.
  update list_items set user_id = '22222222-2222-2222-2222-222222222222',
                        added_by = '11111111-1111-1111-1111-111111111111'
   where item_name = 'Bob added';
  select user_id, added_by into row_owner, row_added_by from list_items where item_name = 'Bob added';
  if row_owner <> '11111111-1111-1111-1111-111111111111'::uuid
     or row_added_by <> '22222222-2222-2222-2222-222222222222'::uuid then
    raise exception 'RLS FAILURE: a contributor rewrote an item''s owner or attribution';
  end if;
  raise notice 'RLS OK: item ownership/attribution cannot be rewritten by a contributor';

  -- The list row itself stays owner-only: no re-sharing, no rename via a plain update, no delete.
  update lists set shared_with = '{}'::uuid[]
   where list_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'RLS FAILURE: a shared member changed who the list is shared with';
  end if;
  delete from lists where list_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'RLS FAILURE: a shared member deleted the list';
  end if;
  raise notice 'RLS OK: shared member cannot re-share or delete the list';

  -- An item Alice added is Alice's to delete; Bob's own row is his to delete.
  delete from list_items where item_name = 'brake bleeding tool';
  get diagnostics affected = row_count;
  if affected <> 0 then
    raise exception 'RLS FAILURE: a shared member deleted an item the owner added';
  end if;
  delete from list_items where item_name = 'Bob added';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'RLS FAILURE: a shared member could not delete their own item';
  end if;
  raise notice 'RLS OK: contributor deletes own item, not the owner''s';

  -- Leave one Bob-added row for the owner-side checks below (the owner must be able to see its
  -- attribution and delete it).
  insert into list_items (list_id, user_id, item_name)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Bob extra');

  -- A hidden list cannot be written into even with its exact uuid.
  begin
    insert into list_items (list_id, user_id, item_name)
    values ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'sneaky');
    did_insert := true;
  exception
    when others then
      did_insert := false;
  end;
  if did_insert then
    raise exception 'RLS FAILURE: a contributor wrote an item onto a list they cannot see';
  end if;
  raise notice 'RLS OK: writing into an invisible list is rejected';
end $$;

-- Back as Alice: the owner sees Bob's additions/tick and can delete his row. Then she unshares,
-- and the list disappears for Bob.
set local app.current_user_id = '11111111-1111-1111-1111-111111111111';
do $$
declare
  affected int;
  added_name text;
begin
  select adder.name into added_name
    from list_items li left join users adder on adder.user_id = li.added_by
   where li.item_name = 'Bob extra';
  if added_name <> 'Bob' then
    raise exception 'RLS FAILURE: the owner could not read the contributor attribution (got %)', added_name;
  end if;

  delete from list_items where item_name = 'Bob extra';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'RLS FAILURE: the owner could not delete an item a contributor added';
  end if;

  update lists set shared_with = '{}'::uuid[]
   where list_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'RLS FAILURE: the owner could not unshare the list';
  end if;
  raise notice 'RLS OK: owner sees attribution, deletes a contributor item, and can unshare';
end $$;

set local app.current_user_id = '22222222-2222-2222-2222-222222222222';
do $$
declare
  visible int;
begin
  select count(*) into visible from lists where list_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  if visible <> 0 then
    raise exception 'RLS FAILURE: an unshared list is still visible to the former grantee';
  end if;
  raise notice 'RLS OK: unsharing removes the list from the former grantee';
end $$;

rollback;
