-- The email classifier becomes per-member, with the household's current prompt as the default.
--
-- Why
-- ---
-- The classifier has always *run* per member: the five-minute sync loop iterates connected members
-- and the route passes the caller's id, so each person's inbox is classified into their own rows.
-- Its configuration was household-wide, though — one prompt and one model in `orchestrator_settings`
-- obeyed by every member. Any member could overwrite it through the Email tab, which is how a
-- personal preference silently became everyone's classifier.
--
-- The fix is the same shape `0099_user_integrations.sql` used for Gmail and Calendar: the value
-- that belongs to a person lives in `user_integration_settings`, RLS-scoped, readable. The prompt
-- and model selections move there.
--
-- The household value is not discarded. The prompt a deployment had already configured becomes
-- `email_classifier_default_prompt`, the value a member inherits until they save their own. That is
-- deliberately a *default*, not another member's data: a member with no row gets the default, and
-- clearing an override returns them to it. The model needs no new default key; an unset member
-- override already falls back to core's `default_decision_model_id`.
--
-- The old household names are deleted rather than left as a second source of truth. The member
-- registry rows are inserted here as well as by `keyRegistry.ts` at boot, so a database inspected
-- before its first boot still has a coherent registry.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0128_email_classifier_per_member.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

-- The default the email package declares on its own manifest. Declaring it keeps the boot
-- reconciliation from treating it as an undeclared name a purge should remove.
insert into setting_keys (key, owner)
values ('email_classifier_default_prompt', 'email')
on conflict (key) do nothing;

-- Preserve the configured prompt exactly once. `do nothing` makes a re-run keep the default that
-- was captured the first time rather than overwriting it from a later member edit.
insert into orchestrator_settings (key, value)
select 'email_classifier_default_prompt', value
  from orchestrator_settings
 where key = 'email_classifier_prompt'
on conflict (key) do nothing;

-- Retire the household keys. The prompt's value now lives as the default above; the model
-- override moves to the per-member store (and was unset on the deployments this was written for).
delete from orchestrator_settings
 where key in ('email_classifier_prompt', 'email_classifier_decision_model_id');
delete from key_consumers
 where kind = 'setting'
   and name in ('email_classifier_prompt', 'email_classifier_decision_model_id');
delete from setting_keys
 where key in ('email_classifier_prompt', 'email_classifier_decision_model_id');

-- The per-member names. The rows themselves are written on first save; no member is seeded with a
-- copy of the default, so a later change to the default still reaches everyone who has not
-- overridden it.
insert into user_integration_setting_keys (key, owner)
values ('email_classifier_prompt', 'email'),
       ('email_classifier_decision_model_id', 'email')
on conflict (key) do nothing;

commit;
