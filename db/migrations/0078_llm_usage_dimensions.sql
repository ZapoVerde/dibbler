-- Usage reporting: the extra dimensions llm_calls needs to answer "what did switching models
-- actually cost me?" rather than only "how many tokens went through the gate."
--
-- llm_calls (0035) already has one row per gated LLM call: user, kind, task, outcome, prompt/
-- completion/total tokens, timestamp. That is enough to count calls. It is not enough to attribute
-- a call to a model, split cache reads/writes from ordinary input, separate reasoning output, or
-- report what the provider actually charged.
--
-- All new columns are nullable on purpose:
--   * model / connection_* are unknown for rows written before this migration. There is no safe
--     backfill — a chat's model can change over time, and a system call does not carry a chat's
--     model at all — so old rows stay honestly unattributed rather than guessed.
--   * cached_input_tokens / cache_write_tokens / reasoning_tokens are only present when the
--     provider reports them. Null means "not reported", not zero.
--   * cost_usd is what the provider reported charging. OpenRouter and OpenCode Go return a cost;
--     DeepSeek and Anthropic do not, so those stay null rather than being estimated from a price
--     table that would drift silently. The UI labels reported cost separately from token counts.
--   * turn_id groups the several provider calls one chat turn can make (tool rounds, a title
--     generation call, a nested classification call). task_id alone is the chat_id and spans many
--     turns.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0078_llm_usage_dimensions.sql

alter table llm_calls
  add column if not exists model text,
  -- Deliberately no FK: this is an audit log, and a connection deleted between resolve and log
  -- must not turn a completed provider call into a failed insert. connection_name is the snapshot
  -- history uses; connection_id is only a stable pointer when the row still exists.
  add column if not exists connection_id uuid,
  add column if not exists connection_name text,
  add column if not exists cached_input_tokens int,
  add column if not exists cache_write_tokens int,
  add column if not exists reasoning_tokens int,
  add column if not exists cost_usd numeric(12,6),
  add column if not exists turn_id uuid;

-- The usage page's two hot reads: "this user's calls in a range" and "this kind's calls in a
-- range". llm_calls is RLS-exempt (0035's own note), so these indexes back the explicit
-- user_id/kind filters the read route must apply itself.
create index if not exists llm_calls_user_recent on llm_calls (user_id, created_at desc);
create index if not exists llm_calls_kind_recent on llm_calls (kind, created_at desc);
create index if not exists llm_calls_model_recent on llm_calls (model, created_at desc);

comment on column llm_calls.model is
  'The effective model served for this call (per-request override when present, otherwise the connection default). Null for rows written before 0078.';
comment on column llm_calls.connection_id is
  'The named llm_connections row used for this call, when known. No FK on purpose: this audit log must not fail because a connection was deleted.';
comment on column llm_calls.connection_name is
  'Snapshot of the connection name at call time, so renaming/deleting a connection does not rewrite history.';
comment on column llm_calls.cached_input_tokens is
  'Input tokens served from the provider cache, when reported. For OpenAI-shaped usage this is a subset of prompt_tokens; Anthropic reports it as an additional bucket.';
comment on column llm_calls.cache_write_tokens is
  'Input tokens written to the provider cache, when reported (Anthropic cache_creation_input_tokens).';
comment on column llm_calls.reasoning_tokens is
  'Reasoning/thinking tokens the provider reports separately from visible output. Null when not reported (reasoning-inclusive output is still in completion_tokens).';
comment on column llm_calls.cost_usd is
  'Amount the provider reported charging for this call. Null rather than estimated when the provider does not report a cost.';
comment on column llm_calls.turn_id is
  'Groups the multiple provider calls one chat/agent turn makes. Null for standalone system calls with no turn.';
