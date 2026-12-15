-- Events + entities: the unified, timestamped projection of what happened across sources, plus
-- canonical identities for the people and organisations those events involve.
--
-- This is structure and display only. The projector that fills these tables is deterministic and
-- idempotent (orchestrator/src/io/eventProjection.ts): no LLM, no fuzzy matching, exact alias hits
-- only. Source tables stay the canonical record (docs/principles.md §1); rows here are derived
-- and can be rebuilt by re-running the projector.
--
-- Apply by hand (the deploy never runs migrations):
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0084_events_entities.sql
--
-- Safe to re-run: tables/indexes use IF NOT EXISTS, policies are dropped before being recreated,
-- and grants are idempotent. Verification: orchestrator/scripts/verify-entities.mjs.

create table if not exists entities (
  entity_id      uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(user_id) on delete cascade,
  kind           text not null check (kind in ('person', 'organisation')),
  canonical_name text not null,
  sort_name      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists entities_user_kind_idx
  on entities (user_id, kind, canonical_name);

create table if not exists entity_aliases (
  alias_id    uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(user_id) on delete cascade,
  entity_id   uuid not null references entities(entity_id) on delete cascade,
  alias_kind  text not null check (alias_kind in ('email', 'merchant_name')),
  alias_value text not null,
  source      text not null,
  source_id   text,
  created_at  timestamptz not null default now(),

  -- The resolution key: the same normalised email (or merchant) arriving from any source maps to
  -- exactly one entity. A future manual merge tool may move aliases between entities, but it must
  -- not weaken this constraint.
  constraint entity_aliases_user_alias_unique unique (user_id, alias_kind, alias_value)
);

create index if not exists entity_aliases_entity_idx
  on entity_aliases (user_id, entity_id);

create table if not exists events (
  event_id          uuid primary key default gen_random_uuid(),
  user_id           uuid not null references users(user_id) on delete cascade,
  kind              text not null check (kind in ('email.received', 'calendar.event', 'purchase')),
  occurred_at       timestamptz not null,
  subject_entity_id uuid references entities(entity_id) on delete set null,
  source            text not null,
  source_id         text not null,
  title             text not null,
  summary           text,
  payload           jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),

  -- Makes the projection idempotent: re-reading a source row updates its event instead of
  -- appending a duplicate.
  constraint events_user_source_source_id_unique unique (user_id, source, source_id)
);

create index if not exists events_user_occurred_idx
  on events (user_id, occurred_at desc);

create index if not exists events_user_subject_occurred_idx
  on events (user_id, subject_entity_id, occurred_at desc);

create index if not exists events_user_kind_occurred_idx
  on events (user_id, kind, occurred_at desc);

alter table entities enable row level security;
alter table entities force row level security;
drop policy if exists user_scoped on entities;
create policy user_scoped on entities
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

alter table entity_aliases enable row level security;
alter table entity_aliases force row level security;
drop policy if exists user_scoped on entity_aliases;
create policy user_scoped on entity_aliases
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

alter table events enable row level security;
alter table events force row level security;
drop policy if exists user_scoped on events;
create policy user_scoped on events
  using (user_id = app_current_user_id())
  with check (user_id = app_current_user_id());

grant select, insert, update, delete on entities to dibbler_app;
grant select, insert, update, delete on entity_aliases to dibbler_app;
grant select, insert, update, delete on events to dibbler_app;
