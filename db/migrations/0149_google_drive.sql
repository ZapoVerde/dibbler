-- Google Drive is a per-member Google grant, like Gmail and Calendar, but its OAuth flow lives in
-- core (io/googleDrive.ts, io/userIntegrations.ts and /v1/me/integrations/drive) because the
-- consent callback, the household OAuth app and the encrypted refresh token are shared
-- infrastructure. The tools are an add-on package, which declares only the non-secret write switch
-- and registers that name itself at boot.
--
-- The refresh-token name is core-owned, so no package declares it. That means nothing inserts it
-- into the registry table that `user_credentials.name` now references (0113 replaced the old CHECK
-- with this foreign key), and a member's first "Connect Google Drive" would fail on the FK. This
-- row is the missing registration; it is idempotent, so a database that already has it is untouched.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0149_google_drive.sql
-- Or: db/migrate.sh apply

begin;

insert into user_credential_names (name, owner) values
  ('google_drive_refresh_token', 'core')
on conflict (name) do nothing;

commit;
