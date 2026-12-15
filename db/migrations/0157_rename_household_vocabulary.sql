-- Rename the household vocabulary out of the database.
--
-- The word "household" described the deployment this project grew up in, not a structural concept:
-- there is no household table and there never was. What does carry the word is a memory table, two
-- setting keys, and four chat-tool names — and those shipped into the schema and into every
-- deployment's tool_calls history, which is why this is a one-off cleanup rather than a rename in
-- passing.
--
-- Done now, deliberately, while there is exactly one deployment (7 rows in the memory table) to
-- carry along. Every day this exists publicly raises the cost.
--
-- What is NOT renamed here, and why:
--   - 'household' as a plugin ConfigScope ('household' | 'member') and as the getUsage scope enum.
--     Both are manifest/API keywords, never persisted; they appear in no user-facing text and no
--     LLM prompt. drop-in and in-tree packages declare scope: 'household' today,
--     so changing the keyword breaks packages outside this repo for no visible gain.
--   - The 'household' shopping category — that is a grocery aisle.

begin;

-- The table. Constraints and indexes are renamed explicitly: Postgres does not rename them with the
-- table, and a schema snapshot full of household_memory_* objects would defeat the point.
alter table household_memory rename to workspace_memory;
alter index household_memory_pkey rename to workspace_memory_pkey;
alter index household_memory_by_user rename to workspace_memory_by_user;
alter table workspace_memory rename constraint household_memory_source_check to workspace_memory_source_check;
alter table workspace_memory rename constraint household_memory_source_chat_id_fkey to workspace_memory_source_chat_id_fkey;
alter table workspace_memory rename constraint household_memory_user_id_fkey to workspace_memory_user_id_fkey;
comment on table workspace_memory is
  'What the agent has learned about a member across chats, one row per fact. Renamed from household_memory in 0157: the row is per-user, not per-deployment, so the old name was misleading.';

-- Setting keys. Both are read by name from code and from packages, so both sides move together.
--
-- The FK runs orchestrator_settings.key -> setting_keys.key, so neither a parent-first nor a
-- child-first UPDATE can work on its own: the child cannot point at a name the parent does not have
-- yet, and the parent cannot lose a name the child still uses. (Both failures were hit by running
-- it, twice, each aborting and rolling back.) So: add the new parent row, move the child to it,
-- then delete the old parent row. That is a rename in three legal steps.
insert into setting_keys (key, owner)
  select 'workspace_timezone', owner from setting_keys where key = 'household_timezone'
  on conflict (key) do nothing;
insert into setting_keys (key, owner)
  select 'chat_memory_memory_prompt', owner from setting_keys where key = 'chat_memory_household_memory_prompt'
  on conflict (key) do nothing;

update orchestrator_settings set key = 'workspace_timezone'        where key = 'household_timezone';
update orchestrator_settings set key = 'chat_memory_memory_prompt' where key = 'chat_memory_household_memory_prompt';

delete from setting_keys where key in ('household_timezone', 'chat_memory_household_memory_prompt');

-- Tool history. tool_calls is append-only usage telemetry; the four chat-memory tools were renamed
-- with the table, so existing rows would otherwise show a tool that no longer exists under two
-- names in the Usage report.
update tool_calls set tool_name = 'create_workspace_memory' where tool_name = 'create_household_memory';
update tool_calls set tool_name = 'get_workspace_memory'    where tool_name = 'get_household_memory';
update tool_calls set tool_name = 'update_workspace_memory' where tool_name = 'update_household_memory';
update tool_calls set tool_name = 'delete_workspace_memory' where tool_name = 'delete_household_memory';

commit;
