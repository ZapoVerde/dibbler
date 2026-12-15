-- key_consumers: which installed package each setting/credential name is for.
--
-- Why this exists
-- ---------------
-- `credential_names` carries one `owner` column, and that column cannot answer the question a purge
-- has to ask: "does anything else still use this value?"
--
-- The obvious fix — widen the primary key to (name, owner) — is not available. `provider_credentials
-- .name` has a foreign key onto `credential_names(name)`, and a foreign key needs the referenced
-- columns unique *on their own*. Widening would mean dropping the FK, which is what rejects a
-- misspelled name at write time. That property is the reason the registry exists (0113), so it is
-- not for sale to gain a join.
--
-- So the many-to-many lives here, with no FK. `owner` stays "which package introduced this name"
-- (provenance, set once, never flipped) and this table becomes the authority for "who uses it now".
--
-- The rule it implements: a value is deleted only when the last consumer goes. A package that is
-- merely disabled still counts, because registration runs before the disable branch in
-- pluginLoader.ts — so "a disabled package's credential survives a purge of a sibling" needs no
-- special case.
--
-- `plugin_id` may be the literal 'core'. That is not decoration: core reads two names that a
-- *package* declares, and without those rows a `calendar` purge would delete the Google OAuth client
-- that every Gmail grant depends on.
--
-- Deliberately NOT RLS-scoped and no agent grant: same class as 0112/0113/0115/0117/0118. This is
-- deployment capability metadata, and telling the agent which credentials exist is a side channel
-- the agent boundary (0042) already refuses.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0125_key_consumers.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

create table if not exists key_consumers (
  kind text not null check (kind in
         ('setting','credential','user_credential','user_integration_setting')),
  -- The name or key, spelled exactly as the registry table spells it. `kind` decides which registry
  -- that is, so no FK is possible here (a name can be legitimate in one kind and absent in another —
  -- `notion_lists_data_source_id` is both a household setting and a per-member integration setting).
  name text not null,
  -- A package id from its manifest, or 'core' for the platform itself.
  plugin_id text not null,
  first_seen_at timestamptz not null default now(),
  primary key (kind, name, plugin_id)
);

comment on table key_consumers is
  'Every (kind, name, package) that declares a setting or credential name. A purge deletes a value only when this table has no row left for it (docs/extensions.md §3).';
comment on column key_consumers.kind is
  'Matches plugin_assets.kind for the four non-file kinds, and names the registry table the name lives in.';
comment on column key_consumers.plugin_id is
  'The declaring package''s manifest id, or ''core'' when the platform itself reads the name.';
comment on column key_consumers.first_seen_at is
  'When this package first declared the name. Informational; the row is the fact.';

create index if not exists key_consumers_by_name on key_consumers (kind, name);

grant select, insert, update, delete on key_consumers to dibbler_app;
-- Deliberately NO grant to dibbler_agent (same boundary as 0112/0113/0115/0117/0118).

-- 0119's rule: a migration that creates a table declares its ownership in the same file, or the
-- deployed metadata check fails. Core, never purged, and droppable only in the sense that it holds no
-- household data — nothing drops it.
insert into table_ownership (table_name, plugin_id, purge_order, droppable) values
  ('key_consumers', null, 100, true)
on conflict (table_name) do update set plugin_id = excluded.plugin_id;

-- ---------------------------------------------------------------------------------------------
-- provider_credentials.label
-- ---------------------------------------------------------------------------------------------
-- `user_credentials` has had a label since 0074, and Gmail uses it so the panel can say *which*
-- mailbox is connected ("configured as alice@example.com" is a different level of confidence
-- than "configured"). Household credentials had nowhere to put the same fact, which matters more for
-- them: one deployment-wide token whose label proves it points at the account somebody meant. The
-- central credentials list is the surface that made the gap visible.
alter table provider_credentials add column if not exists label text;

comment on column provider_credentials.label is
  'A non-secret description of what the value points at (a mailbox address, a login). Display only; never used to resolve anything.';

-- ---------------------------------------------------------------------------------------------
-- Core's own consumer rows
-- ---------------------------------------------------------------------------------------------
-- The one case where the platform, not a package, is a consumer. Both names are declared by
-- `plugins/calendar` because the Calendar settings form is where a person enters the OAuth client,
-- but core reads them in io/userIntegrations.ts to build the client every Gmail grant uses
-- (plugins/email) and every Google Calendar grant uses. Purging calendar must not take mail with it.
--
-- Not backfilled from `owner`: that column still names packages that no longer exist (`library` for
-- the IRC names, `lists` for Notion), and a consumer row for a package that is gone would keep a
-- value alive forever. The rest of the table is populated at boot by keyRegistry.ts, which is also
-- what removes a row when a declaration is dropped.
insert into key_consumers (kind, name, plugin_id) values
  ('setting',    'google_calendar_client_id',     'core'),
  ('credential', 'google_calendar_client_secret', 'core')
on conflict (kind, name, plugin_id) do nothing;

-- `google_calendar_client_id` is registered by 0113's seed as owned by `calendar`, and
-- `google_calendar_client_secret` exists in credential_names the same way. Nothing to record here
-- beyond that; the point of the two rows above is only that core is listed as a *consumer*.

commit;
