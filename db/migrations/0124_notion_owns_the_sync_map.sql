-- Notion becomes an add-on: the identity map it owns changes hands.
--
-- Why
-- ---
-- The Notion mirror used to live inside `plugins/lists` (outbound) with an inbound poll beside it,
-- and was duplicated into `plugins/recipes` because a plugin may not import a sibling. Both copies
-- are gone: the mirror is `plugins/notion` now, and the two packages meet at a core registry
-- (`@dibbler/orchestrator/list-item-events`) rather than at each other.
--
-- `notion_sync_map` is the only table that mirror owns — the mapping between a `list_items` row and
-- the Notion page mirroring it. Moving it makes a purge of the add-on remove the association and
-- leave the items alone, which is the right split: the items are Lists' and stay.
--
-- --- What is NOT moved ---
-- Nothing else. `list_items`, `lists` and the shopping list are core (four core tables hold foreign
-- keys into `list_items`, recipes writes it, and the shopping list is a core surface), so Notion
-- appears in the add-on table as a *connection*, exactly as §1's connector rule says. The two dead
-- household settings from before per-member connections (`notion_owner_user_id`,
-- `notion_lists_data_source_id`) are declared in the package's purge rather than moved: nothing reads
-- them, so the correct outcome for them is deletion, and that is a purge's job.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0124_notion_owns_the_sync_map.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

update table_ownership set plugin_id = 'notion', purge_order = 100, droppable = true
 where table_name = 'notion_sync_map';

commit;
