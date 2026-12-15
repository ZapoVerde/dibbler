-- Entities, defined — and a human correction path over the derived spine.
--
-- What an entity is
-- -----------------
-- An entity is a party that events happen to or about, which has no canonical table of its own.
--
-- That second clause is the load-bearing one, and it is what keeps the concept from swallowing
-- everything. A note, a recipe, a list, a book and a calendar occurrence are all *domain rows*: each
-- has a table with its own columns, its own writes and its own page. Turning one of them into an
-- entity would leave the entity table holding a name and a kind while the rating, the mood tags and
-- the ingredient list had nowhere to live. So a thing that already has a table is not an entity, no
-- matter how nameable it is.
--
-- The first clause removes the other end. An entity with no events has nothing to show and nothing
-- linking to it; it is a name in a list, not a party in the record. That is why entities are
-- created by the projector from a source row rather than authored as a taxonomy.
--
-- What is left is the residue: the people who email the household and the organisations it buys
-- from — the parties that appear *inside* events (as `subject_entity_id`) but are not themselves
-- the occasion. Identity is by alias, never by name: an entity is reached through the exact,
-- normalised key `(alias_kind, alias_value)` that a source produced (an email address, a merchant
-- string, and now a plain name), because two things with the same name may be different parties and
-- one party may answer to several names.
--
-- Rows here are derived from sources and rebuildable by re-running the projector
-- (orchestrator/src/io/eventProjection.ts). The one deliberate exception is a manual alias: the
-- tools below let a member create an entity, attach an alias, rename one and merge two, and those
-- writes survive a projection because the projector resolves aliases before it creates anything and
-- never overwrites a canonical name it finds.
--
-- Why this migration
-- ------------------
-- 0084 shipped the spine read-only: entities could only be born inside a projector run, so a
-- member could not add the person who never emails, correct a sender whose display name was absent
-- the first time it was seen, or fold the two rows a single merchant's spelling variants produced.
-- The migration comment in 0084 promised a manual merge tool; this is it, plus the alias kind that
-- makes a hand-made grouping expressible at all.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0144_entity_corrections.sql
-- Or, once the ledger is up to date: db/migrate.sh apply

begin;

-- ---------------------------------------------------------------------------------------------
-- A third alias kind: the name a member groups by, when no address exists
-- ---------------------------------------------------------------------------------------------

-- 0084's CHECK allowed the two keys a source can produce. A member-made entity often has neither:
-- "the plumber", "Nan", a tradesperson with no email on file. `name` is the key for those, stored
-- normalised (trimmed, lowercased, whitespace collapsed) exactly like merchant_name, so the same
-- grouping rule — one exact key, one entity — holds for all three kinds.
alter table entity_aliases drop constraint if exists entity_aliases_alias_kind_check;
alter table entity_aliases add constraint entity_aliases_alias_kind_check
  check (alias_kind in ('email', 'merchant_name', 'name'));

-- The alias a projector wrote and the alias a member re-pointed are different claims about the
-- same key, and only the column already called `source` can tell them apart. Values in use:
-- 'email_classifications', 'seqta_contacts', 'purchases' (projectors) and 'manual' (a member).
comment on column entity_aliases.alias_kind is
  'How the key is read: email is a normalised address, merchant_name a normalised trading name, name a normalised personal or informal label. The three share one uniqueness rule — one exact key per member, one entity.';
comment on column entity_aliases.alias_value is
  'The normalised lookup key, not the display text: trimmed, lowercased, whitespace collapsed. Compare it; never render it as a label when the entity has a canonical_name.';
comment on column entity_aliases.source is
  'Which projection produced the key (email_classifications, seqta_contacts, purchases), or manual when a member attached or moved it by hand. A manual alias outranks a projector because it is what later lookups find first.';

comment on table entities is
  'Canonical parties that events happen to or about, which have no canonical table of their own. Derived from sources, except the ones a member creates or renames by hand.';
comment on column entities.kind is
  'A display label, not a taxonomy: the entity page branches on it. A role account (noreply@, billing@, info@) is an organisation; anything else from email is a person. A value that needs its own behaviour needs its own column.';
comment on table entity_aliases is
  'One exact, normalised key per member per entity — an address, a merchant string, or a plain name. This table is the only way an entity is resolved; two parties with one name stay two entities, and one party with two names is reached through both keys.';

-- ---------------------------------------------------------------------------------------------
-- Agent SQL reach
-- ---------------------------------------------------------------------------------------------

-- 0042's allow-list predates the spine (0084) and 0096/0100 closed the same omission for books and
-- habits, so the agent has never been able to see these three tables: `run_sql` answered
-- "permission denied" while dibbler_app could read the same rows.
--
-- Writes are deliberately asymmetric. entities/entity_aliases are now partly authored (the
-- correction tools below land here), so the agent gets the same CRUD it has on every other
-- member-authored table. events stays SELECT-only: it is a projection, so a write would be erased
-- by the next five-minute tick, and inviting the agent to edit a mirror it cannot persist is a trap
-- rather than a capability. RLS still applies either way — run_sql sets app.current_user_id, and
-- all three tables force row-level security, so this is the member's own record, never the
-- household's.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'dibbler_agent') then
    raise notice '0144_entity_corrections: dibbler_agent does not exist — agent SQL is off; skipping';
    return;
  end if;

  grant select, insert, update, delete on entities, entity_aliases to dibbler_agent;
  grant select on events to dibbler_agent;
end $$;

commit;
