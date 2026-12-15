-- Durable, server-owned chat turns.
--
-- Before this, a persisted chat turn lived only inside the HTTP request that started it:
-- POST /v1/chat/completions held the connection open for the whole provider call, registered its
-- AbortController under the chat_id, and aborted that controller when the client's socket closed
-- (server/httpServer.ts's res.on('close')). Backgrounding a mobile browser therefore cancelled
-- the turn, and there was nothing on the server to reattach to afterwards — the user row survived,
-- the reply never existed.
--
-- A durable turn inverts that ownership. POST /v1/chat/turns writes one row here, starts a worker,
-- and answers 202 immediately. The worker holds its own controller; the HTTP connection is only an
-- observation channel. Closing it detaches an observer, never the work.
--
-- Why a table and not just the in-memory registry the Stop button already uses:
--   * turnAbort.ts forgets everything on restart. A turn that outlives its socket must outlive a
--     deploy too, or the UI cannot tell "still running" from "died when the process did".
--   * `request_id` is the idempotency key. A client that lost the 202 (a dropped mobile
--     connection) retries the same UUID and gets the same turn back instead of a second one.
--   * `interruptUnfinished` at boot is what makes a crash honest: the turn is marked interrupted
--     rather than silently vanishing, and is never automatically re-run or re-billed.
--
-- The payload columns (content/attachments/images/model) are cleared when a turn reaches a
-- terminal status. They exist to let a retry or a resumed worker reproduce the turn exactly; once
-- it has settled, the transcript in chat_messages is the record and a multi-megabyte image blob
-- has no reason to stay.
--
-- Apply by hand, same as 0003-0078:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0080_chat_turns.sql

create table chat_turns (
  turn_id       uuid primary key default gen_random_uuid(),
  chat_id       uuid not null references chat_sessions(chat_id) on delete cascade,
  user_id       uuid not null references users(user_id),

  -- Client-generated, held across retries of the same intent. The pair is the idempotency key:
  -- a retried POST returns the existing row rather than starting a second turn.
  request_id    uuid not null,

  status        text not null check (status in ('accepted','running','completed','failed','stopped','interrupted')),

  -- The request, kept only until the turn settles (see the header). `content` is the new user
  -- message; history is always re-read from chat_messages, never accepted from the client, so a
  -- stale browser cannot replay a history the server has since moved past.
  content       text,
  attachments   jsonb,
  images        jsonb,
  model         text,

  error         text,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,

  unique (chat_id, request_id)
);

-- At most one unfinished turn per chat. This is the durable form of the per-chat interactive
-- lock (orchestrator/interactiveTurnLock.ts): two overlapping turns on one transcript corrupt it,
-- so the database — not a client's local in-flight flag — is what refuses the second one.
create unique index chat_turns_one_unfinished
  on chat_turns (chat_id)
  where status in ('accepted', 'running');

-- "Is anything running for this chat" (the active route, the status side channel) and the
-- boot-time interrupt sweep both read this shape.
create index chat_turns_by_chat_recent on chat_turns (chat_id, created_at desc);

alter table chat_turns enable row level security;
alter table chat_turns force row level security;
create policy user_scoped on chat_turns
  using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

grant select, insert, update, delete on chat_turns to dibbler_app;
