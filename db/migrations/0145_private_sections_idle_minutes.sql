-- 0145_private_sections_idle_minutes.sql — the inactivity timeout for the Urge/Quotes privacy prompt.
--
-- 0113 turned orchestrator_settings.key into a foreign key onto setting_keys, so a new core setting
-- needs its registry row before the first write can land. The value is stored by
-- adminSettingsIo.ts's setPrivateSectionsSettings (via the generic orchestrator_settings store); no
-- table or column changes. 0 means "never re-lock"; the default is applied in code when the row is
-- absent, so a deployment that never visits the field keeps the five-minute behaviour.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0145_private_sections_idle_minutes.sql

insert into setting_keys (key, owner) values
  ('private_sections_idle_minutes', 'core')
on conflict (key) do nothing;
