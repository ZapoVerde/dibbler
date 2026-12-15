-- Email becomes an add-on: its two tables change hands.
--
-- Why
-- ---
-- `plugins/email` has owned the Gmail tools, the classifier, the applier and the five-minute sync
-- loop for a while. The only thing still core was the four /v1/email/classifier routes and the two
-- tables behind them — which is why turning the add-on off removed the tools, stopped the loop, and
-- left the Email tab opening onto live endpoints reading a table nothing was updating.
--
-- This migration moves both tables into the package's ownership, so a purge of `email` removes the
-- capability and a purge of anything else cannot touch it. The routes moved with them (that part is
-- code, not schema).
--
-- --- purge_order ---
-- `email_classification_events` is an append-only history whose rows reference messages by
-- `message_id`, not by a foreign key, so there is no dependency between the two tables to encode.
-- Both stay at 100 and either order is safe; they are kept distinct only so a purge report names
-- them separately.
--
-- --- What stays core ---
-- `io/eventProjectionSources/email.ts` reads `email_classifications` to project `email.received`
-- events and sender entities into the spine. That is a real core→package table read, and unlike
-- SEQTA's (which became a registered source in 0121's follow-up) it is *not* guarded: the projection
-- assumes the table exists. Disabling Email therefore does not break the spine today only because a
-- disabled package keeps its tables — the read is of data, not of code. Making it a registered
-- source is the follow-up that would let a purge of this package be safe without a code change; it
-- is recorded in docs/modularity.md §12 rather than silently depended on here.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0122_email_owns_the_classifier.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

update table_ownership set plugin_id = 'email', purge_order = 100, droppable = true
 where table_name = 'email_classifications';
update table_ownership set plugin_id = 'email', purge_order = 100, droppable = true
 where table_name = 'email_classification_events';

commit;
