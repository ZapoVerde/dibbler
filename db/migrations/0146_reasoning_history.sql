-- Reasoning carry-over between turns.
--
-- Why this exists
-- ---------------
-- Dibbler already stores each assistant reply's provider-native reasoning
-- (chat_messages.reasoning, added with the reasoning feature). Until now it was display-only:
-- history was rebuilt as {role, content}, so a model never saw what it thought on an earlier turn.
-- The Chat tab's OpenCode-style continuity makes that a per-connection policy:
--
--   enabled          replay every prior assistant reply's reasoning;
--   tool-call-turns  replay only replies whose own turn called at least one tool;
--   disabled         replay none between turns.
--
-- `tool-call-turns` needs a fact the transcript did not record: whether the turn that produced a
-- reply actually called a tool. `used_tools` is that marker. It lives on the message row and on
-- every swipe for the same reason content/reasoning do: the active variant is what a later turn
-- reads, and cycling variants must not carry the wrong turn's marker.
--
-- This policy governs history only. A reasoning model's follow-up round after a tool result always
-- replays that round's own reasoning — DeepSeek/xAI reject the continuation without it, and that is
-- a wire requirement rather than something an operator can disable.
--
-- Applied by hand, same as every post-initdb migration:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0146_reasoning_history.sql

alter table chat_messages add column if not exists used_tools boolean not null default false;
alter table chat_message_swipes add column if not exists used_tools boolean not null default false;

alter table llm_connections add column if not exists reasoning_history text not null default 'tool-call-turns';
alter table llm_connections drop constraint if exists llm_connections_reasoning_history_check;
alter table llm_connections add constraint llm_connections_reasoning_history_check
  check (reasoning_history in ('enabled', 'tool-call-turns', 'disabled'));
