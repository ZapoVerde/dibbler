-- Backfill table ownership and the missing comment for a handful of core tables added after 0119.
--
-- 0119 seeded table_ownership before these tables existed; later migrations created them without
-- adding their ownership row (and 0157 renamed household_memory to workspace_memory without moving
-- its ownership row). The deployed table-metadata check requires every public table to have both
-- an ownership row and a comment, so a fresh install failed that check on them.

begin;

update table_ownership
   set table_name = 'workspace_memory'
 where table_name = 'household_memory';

insert into table_ownership (table_name, plugin_id, purge_order, droppable) values
  ('workspace_memory',   null, 100, true),
  ('vision_connections', null, 100, true),
  ('recipe_batches',     null, 100, true),
  ('recipe_versions',    null, 100, true),
  ('chat_themes',        null, 100, true)
on conflict (table_name) do nothing;

comment on table chat_themes is
  'Per-chat generated backdrop themes and their image-path/status lifecycle.';

commit;
