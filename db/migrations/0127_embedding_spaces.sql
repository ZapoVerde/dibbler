-- Embedding spaces: every vector belongs to a named (provider, model, dimension), and a provider
-- switch is a pointer change rather than an ALTER TABLE.
--
-- Why this exists
-- ---------------
-- The four `vector_embed vector(2048)` columns tied the database to one provider and one width. A
-- household that wanted to try another embeddings provider had one path: `alter column ... type
-- vector(N)` on every table, re-embed every row, and hope the float width agreed. There was no way
-- to keep the old vectors while the new provider was being tried, and no way back except doing all
-- of it again.
--
-- The shape here is a side table instead of a generation column on four tables:
--
--   embedding_spaces   one row per (provider, model, dimension) the household may search in.
--                       Exactly one is `active`; that status is the pointer Search reads.
--   embeddings         (subject_kind, subject_id, space_id) -> vector. Old and new spaces coexist,
--                       so a partial backfill is honest and a rollback keeps the old ranking.
--   embedding_transfers a resumable backfill and the token estimate for it. Pending/running/paused
--                       are one open transfer at a time; completion flips the pointer in one
--                       transaction.
--
-- The four legacy `vector_embed` columns are retyped to untyped `vector`, not dropped. pgvector
-- accepts mixed dimensions in an untyped column, so this migration is safe on a database that
-- already holds 2048-dimensional rows while a new space uses another width. They stay only as the
-- source for this one-time copy and as evidence of the old shape; nothing reads them after it.
-- `unstructured_notes.vector_embed` is deliberately NOT copied into `embeddings`: its two rows are
-- slated for deletion, and this ticket's notes say not to migrate them.
--
-- The copy below tags the existing 288 vectors as the one seeded space without re-embedding any of
-- them. The orchestrator reconciles that space's provider/model with DIBBLER_EMBEDDINGS_* on the
-- first boot (io/embeddingSpaces/store.ts), because a .sql file cannot read the deployment's env.
--
-- Transfer coverage is deliberately the 246 document-chunk and chat-chunk rows, not all 288. A
-- document-level vector has no reader and no stored source text to re-embed it from, and a note
-- vector is excluded by this ticket's instruction. Counting them would make a transfer that can
-- never reach zero. Both kinds still live in `embeddings` and are written to the active space when
-- their row is next saved.
--
-- Search is only correct with the space predicate: cross-space `<->` errors in pgvector, so a
-- query that forgets `space_id` fails loudly rather than silently mixing providers. The
-- verification script asserts every search query carries it.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0127_embedding_spaces.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

-- ---------------------------------------------------------------------------------------------
-- The spaces
-- ---------------------------------------------------------------------------------------------

create table if not exists embedding_spaces (
  space_id     uuid primary key default gen_random_uuid(),
  -- Stable, human-readable identity. A transfer names it in the UI and an error can point at it.
  name         text not null unique,
  -- The adapter the orchestrator builds for this space. Closed on purpose: a typo must fail here,
  -- not at the first embed call inside a background transfer.
  provider     text not null check (provider in ('voyage', 'openai')),
  model        text not null,
  dimension    integer not null check (dimension > 0),
  status       text not null default 'inactive' check (status in ('active', 'inactive')),
  created_at   timestamptz not null default now(),
  activated_at timestamptz
);

comment on table embedding_spaces is
  'One named embedding provider/model/dimension. Exactly one row is active; Search reads only that space.';
comment on column embedding_spaces.status is
  'active is the pointer Search uses. A transfer never changes it until it flips on completion.';

-- Exactly one pointer. A partial unique index rather than a CHECK, because the fact is about the
-- set of rows, not one row.
create unique index if not exists embedding_spaces_one_active
  on embedding_spaces ((status)) where status = 'active';

-- Seed the space for the vectors already in the database. Fixed id so the copy below is obvious.
-- `legacy` is a marker, not a product name: ensure.ts replaces both name and model with the
-- deployment's env on first boot, then stops treating it specially.
insert into embedding_spaces (space_id, name, provider, model, dimension, status, activated_at)
select '00000000-0000-4000-8000-000000000001', 'legacy', 'voyage', 'voyage-4', 2048, 'active', now()
where not exists (select 1 from embedding_spaces);

grant select, insert, update, delete on embedding_spaces to dibbler_app;

-- ---------------------------------------------------------------------------------------------
-- The side table
-- ---------------------------------------------------------------------------------------------

create table if not exists embeddings (
  subject_kind text not null check (subject_kind in ('document', 'document_chunk', 'chat_chunk', 'note')),
  -- A documents.doc_id, document_chunks.chunk_id or chat_chunks.chunk_id, depending on kind. No FK
  -- is possible across the three source tables; the cleanup below and the source-table deletes are
  -- what keep this table honest.
  subject_id   uuid not null,
  space_id     uuid not null references embedding_spaces(space_id) on delete cascade,
  -- Denormalised so RLS can be a row predicate. The subject_id alone has no user column, and a
  -- policy that re-derived the owner per subject kind would be three fragile subqueries.
  user_id      uuid not null references users(user_id) on delete cascade,
  vector       vector not null,
  created_at   timestamptz not null default now(),
  primary key (subject_kind, subject_id, space_id)
);

comment on table embeddings is
  'One vector per (subject, embedding space). UNTYPED vector on purpose: spaces may use different dimensions.';
comment on column embeddings.subject_kind is
  'document (documents.doc_id), document_chunk (document_chunks.chunk_id), chat_chunk (chat_chunks.chunk_id) or note (unstructured_notes.note_id).';

create index if not exists embeddings_by_space on embeddings (space_id, subject_kind);
create index if not exists embeddings_by_subject on embeddings (subject_kind, subject_id);

alter table embeddings enable row level security;
alter table embeddings force row level security;
create policy user_scoped on embeddings
  using (user_id = app_current_user_id()) with check (user_id = app_current_user_id());

grant select, insert, update, delete on embeddings to dibbler_app;

-- ---------------------------------------------------------------------------------------------
-- Copy today's vectors into the seeded space. No re-embedding.
-- ---------------------------------------------------------------------------------------------

insert into embeddings (subject_kind, subject_id, space_id, user_id, vector)
select 'document', d.doc_id, s.space_id, d.user_id, d.vector_embed
  from documents d
  cross join embedding_spaces s
 where s.name = 'legacy' and d.vector_embed is not null
on conflict do nothing;

insert into embeddings (subject_kind, subject_id, space_id, user_id, vector)
select 'document_chunk', c.chunk_id, s.space_id, c.user_id, c.vector_embed
  from document_chunks c
  cross join embedding_spaces s
 where s.name = 'legacy' and c.vector_embed is not null
on conflict do nothing;

insert into embeddings (subject_kind, subject_id, space_id, user_id, vector)
select 'chat_chunk', c.chunk_id, s.space_id, c.user_id, c.vector_embed
  from chat_chunks c
  cross join embedding_spaces s
 where s.name = 'legacy' and c.vector_embed is not null
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- Untype the legacy columns. Kept, but nothing reads or writes them after this migration.
-- ---------------------------------------------------------------------------------------------

alter table documents       alter column vector_embed type vector;
alter table document_chunks alter column vector_embed type vector;
alter table chat_chunks     alter column vector_embed type vector;
alter table unstructured_notes alter column vector_embed type vector;

comment on column documents.vector_embed is
  'Legacy pre-0127 vector. Nothing reads or writes this; use embeddings(document, doc_id, space_id).';
comment on column document_chunks.vector_embed is
  'Legacy pre-0127 vector. Nothing reads or writes this; use embeddings(document_chunk, chunk_id, space_id).';
comment on column chat_chunks.vector_embed is
  'Legacy pre-0127 vector. Nothing reads or writes this; use embeddings(chat_chunk, chunk_id, space_id).';
comment on column unstructured_notes.vector_embed is
  'Legacy pre-0127 vector. Deliberately not copied into embeddings; this table is slated for deletion.';

-- ---------------------------------------------------------------------------------------------
-- Transfers
-- ---------------------------------------------------------------------------------------------

create table if not exists embedding_transfers (
  transfer_id       uuid primary key default gen_random_uuid(),
  target_space_id   uuid not null references embedding_spaces(space_id) on delete cascade,
  previous_space_id uuid references embedding_spaces(space_id) on delete set null,
  status            text not null default 'pending'
                    check (status in ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  -- The honest starting point. `total_rows` is what was missing when the plan was made;
  -- `embedded_rows` is what this transfer has inserted. New rows can arrive while it runs, so the
  -- live "still missing" number is recomputed rather than derived from these two.
  total_rows        integer not null default 0,
  embedded_rows     integer not null default 0,
  estimated_tokens  bigint not null default 0,
  processed_tokens  bigint not null default 0,
  last_error        text,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  updated_at        timestamptz not null default now(),
  completed_at      timestamptz
);

comment on table embedding_transfers is
  'A resumable backfill of one space. The pointer flips only when the transfer completes.';
comment on column embedding_transfers.estimated_tokens is
  'Rough ceil(characters / 4) estimate over the rows missing at creation. Labelled an estimate because embedding spend is unmetered.';
comment on column embedding_transfers.processed_tokens is
  'The same estimate summed over rows this transfer actually embedded, so a stopped transfer reports what it has spent.';

-- One open transfer across all spaces. Two targets at once would mean two providers being written
-- to on every new row, and an ambiguous "which one flips next" question in the UI.
create unique index if not exists embedding_transfers_one_open
  on embedding_transfers ((true))
  where status in ('pending', 'running', 'paused', 'failed');

create index if not exists embedding_transfers_by_target on embedding_transfers (target_space_id, status);

grant select, insert, update, delete on embedding_transfers to dibbler_app;

-- ---------------------------------------------------------------------------------------------
-- The second provider's credential name
-- ---------------------------------------------------------------------------------------------
-- `voyage_api_key` already exists. The OpenAI adapter is the second provider this ticket requires,
-- so its key needs a registry row before the FK on provider_credentials accepts it. Core owns it,
-- exactly like the other provider keys; no consumer row is needed because no package declares it.
insert into credential_names (name, owner) values ('openai_api_key', 'core')
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Ownership metadata (0119's rule)
-- ---------------------------------------------------------------------------------------------

insert into table_ownership (table_name, plugin_id, purge_order, droppable) values
  ('embedding_spaces', null, 100, true),
  ('embeddings', null, 100, true),
  ('embedding_transfers', null, 100, true)
on conflict (table_name) do update set plugin_id = excluded.plugin_id;

commit;
