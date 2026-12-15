-- An explicit flag naming who the household's usage report is restricted to.
--
-- Before this, Dibbler had no role model at all. `users` was (user_id, name, created_at), and
-- "admin" meant only "presented DIBBLER_ADMIN_API_KEY, or reached the origin through Access"
-- (server/httpServer.ts's isAdminAuthorized). That is fine for rotating credentials — one shared
-- secret for one household — but it cannot answer "who should see everyone's LLM spend", and under
-- Access every household identity already passes it.
--
-- The flag means "restrict household usage to these members", not "may see usage". While nobody is
-- flagged, every member can see household usage; the first Grant turns that off and limits it to
-- the flagged set (io/users.ts's header has the full rationale). That is a bootstrap rule so a
-- fresh install needs no data step, and it also means a household can never lock itself out of the
-- report: clearing the last flag re-opens it rather than closing it to everyone.
--
-- Deliberately a boolean, not a roles table. Dibbler is a single-household deployment and the
-- only distinction that exists is who the usage report is limited to. A roles table now would be
-- an abstraction with exactly one row in it.
--
-- Not RLS-scoped: `users` is the root of the RLS graph and is exempt (0002_schema.sql's own note),
-- and dibbler_app already holds select/insert/update/delete on it via 0002's default privileges.
-- dibbler_agent is granted nothing on it (0042_agent_role.sh), so the SQL agent still cannot read
-- or grant itself this flag.
--
-- No seed: "nobody flagged" is a valid starting state with defined behaviour, so guessing at a row
-- would only narrow the report earlier than the household asked for. To restrict it by hand:
--   update users set is_admin = true where user_id = '<uuid>';
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0085_user_admin.sql

alter table users
  add column if not exists is_admin boolean not null default false;

comment on column users.is_admin is
  'Restricts household-wide usage (GET /v1/usage?scope=household and get_usage scope=household) to the flagged members. While no non-system user is flagged, every member may see it. Never inferred from the static admin key or an Access identity.';
