-- Plugin enablement state.
--
-- Why this exists
-- ---------------
-- Every plugin used to register unconditionally: loadPlugins imported each directory and called
-- registerTools. There was no way to run a deployment with an add-on switched off, so the only way
-- to remove one was to delete its package and rebuild.
--
-- This table is that switch. A row is an explicit admin choice; no row means "not configured", and
-- the loader then takes the package's own `enabledByDefault` (false unless it says otherwise).
--
-- Seeding is deliberately NOT done here. A .sql migration runs on a brand-new volume through
-- docker-entrypoint-initdb.d as well as on an existing one, so a seed here would hand every fresh
-- install all thirteen add-ons — the exact opposite of default-off. bootstrap/pluginState.ts does
-- the seed at boot instead, where it can tell an established database from an empty one.
--
-- Deliberately NOT RLS-scoped: this is deployment capability metadata, the same class as
-- `applied_migrations` and the key registry (0113), not household data. Every member sees the same
-- answer because the tool registry is built once per process.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0115_plugin_state.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

create table if not exists plugin_state (
  plugin_id  text primary key,
  enabled    boolean not null,
  updated_at timestamptz not null default now(),
  -- Who flipped it. Nullable: a boot-time seed has no actor, and a deleted member should not take
  -- the deployment's configuration with them.
  updated_by uuid references users(user_id) on delete set null
);

comment on table plugin_state is
  'Per add-on enablement, admin-managed and household-wide. No row means "not configured" — the package''s own enabledByDefault applies. Written by bootstrap/pluginState.ts and POST /v1/admin/plugins.';
comment on column plugin_state.plugin_id is
  'The manifest id from the package''s `info`, not its directory name — they differ for plugins/irc (id "library").';
comment on column plugin_state.updated_by is
  'The admin who last flipped it. Null for a boot-time seed or when the member was deleted.';

grant select, insert, update, delete on plugin_state to dibbler_app;

-- Deliberately NO grant to dibbler_agent: the agent reads household data, not deployment
-- configuration, the same boundary 0113's registry tables follow.

commit;
