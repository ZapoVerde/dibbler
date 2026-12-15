-- Table and column metadata: what each table is, who owns it, and which columns need explaining.
--
-- Why this exists (docs/modularity.md §6, rule 8):
--
-- A package that creates tables must say what they are, and a purge must know who owns them. The
-- two halves are deliberately different mechanisms:
--
--   comments      -- prose, for a person and for describe_table/list_tables. Free text.
--   table_ownership -- a contract, because the purge sequence must not parse prose. A typo in a
--                     machine-read comment would silently change behaviour; a column cannot.
--
--
-- Scope: every table gets a comment (this file); only columns whose name does not carry their
-- meaning get one. A comment that says "the user's timezone" on a column that no longer stores one
-- is worse than no comment, and commenting all 1,157 columns guarantees that outcome.
--
-- Apply by hand on an existing volume:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0119_table_metadata.sql
-- Or, once the ledger exists:  db/migrate.sh apply

begin;

-- ---------------------------------------------------------------------------------------------
-- The ownership contract, read by the purge sequence
-- ---------------------------------------------------------------------------------------------

create table if not exists table_ownership (
  table_name  text primary key,
  -- Null means core. Not an FK onto plugin_assets: an ownership row exists for every table,
  -- including ones no package declares assets for, and a table can outlive its package.
  plugin_id   text,
  -- Leaves first, so a child table deletes its rows before its parent. Meaningless for core tables,
  -- which are never purged, but harmless and kept for a uniform shape.
  purge_order integer not null default 0,
  -- False when a surviving table holds an FK into this one, so a purge must empty rather than drop.
  droppable   boolean not null default true,
  note        text
);

comment on table table_ownership is
  'One row per public table: the package that owns it (null = core), purge ordering, and whether a purge may drop it. Read by orchestrator/src/orchestrator/purge.ts.';
comment on column table_ownership.plugin_id is
  'The owning package''s manifest id, or null for core. Informational for core rows: they are never purged.';
comment on column table_ownership.droppable is
  'False when a surviving table has a foreign key into this one. Set by whichever migration adds that FK, in the same file.';

grant select, insert, update, delete on table_ownership to dibbler_app;
-- Deliberately NO grant to dibbler_agent: deployment metadata, not household data.

-- ---------------------------------------------------------------------------------------------
-- Ownership rows
-- ---------------------------------------------------------------------------------------------

insert into table_ownership (table_name, plugin_id, purge_order, droppable) values
  ('users', null, 100, true),
  ('setting_keys', null, 100, true),
  ('credential_names', null, 100, true),
  ('user_credential_names', null, 100, true),
  ('user_integration_setting_keys', null, 100, true),
  ('orchestrator_settings', null, 100, true),
  ('provider_credentials', null, 100, true),
  ('user_credentials', null, 100, true),
  ('user_github_settings', null, 100, true),
  ('user_integration_settings', null, 100, true),
  ('plugin_state', null, 100, true),
  ('plugin_data_version', null, 100, true),
  ('plugin_assets', null, 100, true),
  ('table_ownership', null, 100, true),
  ('applied_migrations', null, 100, true),
  ('chat_sessions', null, 100, true),
  ('chat_messages', null, 11, true),
  ('chat_message_swipes', null, 4, true),
  ('chat_message_images', null, 6, true),
  ('chat_message_thumbnails', null, 5, true),
  ('chat_turns', null, 10, true),
  ('chat_sync_points', null, 9, true),
  ('chat_chunks', null, 7, true),
  ('chat_memory_entries', null, 8, true),
  ('household_memory', null, 100, true),
  ('notes', null, 100, true),
  ('folders', null, 100, true),
  ('documents', null, 100, true),
  ('document_chunks', null, 16, true),
  ('entities', null, 19, true),
  ('entity_aliases', null, 18, true),
  ('events', null, 20, true),
  ('lists', null, 100, true),
  ('list_items', null, 15, true),
  ('products', null, 100, true),
  ('notion_sync_map', null, 100, true),
  ('product_aliases', null, 0, true),
  ('recipes_meals', null, 100, true),
  ('meal_plan_entries', null, 13, true),
  ('shopping_logs', null, 14, true),
  ('checklists', null, 100, true),
  ('checklist_items', null, 100, true),
  ('checklist_item_completions', null, 2, true),
  ('calendar_events', null, 100, true),
  ('calendar_google_sync_map', null, 100, true),
  ('active_timers', null, 100, true),
  ('scheduled_jobs', null, 100, true),
  ('notification_logs', null, 100, true),
  ('prompt_stacks', null, 100, true),
  ('prompt_stack_slots', null, 17, true),
  ('prompt_presets', null, 100, true),
  ('llm_connections', null, 100, true),
  ('image_connections', null, 100, true),
  ('grounding_connections', null, 100, true),
  ('decision_models', null, 100, true),
  ('vision_images', null, 100, true),
  ('vision_image_lines', null, 3, true),
  ('unstructured_notes', null, 100, true),
  ('sql_audit', null, 100, true),
  ('tool_calls', null, 100, true),
  ('llm_calls', null, 100, true),
  ('analysis_artifacts', null, 100, true),
  ('python_runs', null, 100, true),
  ('recovery_checkpoints', null, 100, true),
  ('recovery_worker_heartbeat', null, 100, true),
  ('whatsapp_chats', 'whatsapp', 25, true),
  ('whatsapp_messages', 'whatsapp', 24, true),
  ('whatsapp_links', 'whatsapp', 23, true),
  ('whatsapp_media_extracts', 'whatsapp', 22, true)
on conflict (table_name) do update set
  plugin_id = excluded.plugin_id,
  purge_order = excluded.purge_order;
-- droppable is deliberately NOT reset on conflict: it is set by the migration that adds an FK into
-- the table, and re-running this file must not un-learn it.


-- ---------------------------------------------------------------------------------------------
-- Table comments
-- ---------------------------------------------------------------------------------------------

comment on table users is
  'One row per household member. The root of the RLS graph, and itself exempt: every user-scoped table references this, and dibbler_agent is granted nothing on it.';
comment on table setting_keys is
  'Every valid orchestrator_settings.key. The app role inserts a plugin''s names at boot; orchestrator_settings.key references this.';
comment on table credential_names is
  'Every valid provider_credentials.name. The FK is what rejects a typo at write time instead of storing a value nothing reads.';
comment on table user_credential_names is
  'Every valid user_credentials.name — the per-member secrets.';
comment on table user_integration_setting_keys is
  'Every valid user_integration_settings.key — per-member, non-secret integration config.';
comment on table orchestrator_settings is
  'Household-wide, non-secret runtime config, keyed by the closed vocabulary in setting_keys. Read live where the value can change without a restart, once at boot where it cannot.';
comment on table provider_credentials is
  'Household-wide encrypted secrets, write-only by design: a value can be set and reported as configured, never read back. Deliberately no RLS and no agent grant.';
comment on table user_credentials is
  'Per-member encrypted secrets (a GitHub PAT, a personal Google refresh token), RLS-scoped so one member''s grant is never read on another''s behalf.';
comment on table user_github_settings is
  'Per-member GitHub write preference. Same RLS scope as the token; off by default, because a read-only connector should not become a write path by omission.';
comment on table user_integration_settings is
  'Per-member, non-secret integration configuration (which calendar, which Notion data source, a Google sync cursor). Visible on purpose: hiding a selector protects nothing.';
comment on table plugin_state is
  'Per-add-on enablement, admin-managed and household-wide. No row means "not configured" — the package''s own enabledByDefault applies.';
comment on table plugin_data_version is
  'The newest package version that has booted against this database. A build older than the row refuses to load that package, which is what makes keeping data across uninstall safe.';
comment on table plugin_assets is
  'What a package owns, recorded at boot from its manifest, so a purge still works after the package directory is deleted.';
comment on table applied_migrations is
  'Which migration files have been applied, keyed by (plugin_id, filename). Written by db/migrate.sh; never read at runtime.';
comment on table chat_sessions is
  'One row per conversation: its title, folder, params, per-chat tool allow-list, prompt stack and Canvas focus. Archived rather than deleted when a person archives a chat.';
comment on table chat_messages is
  'Every message in every chat, in order. The source of truth for a transcript; derived tables (chunks, digests, thumbnails) hang off it by cascade so a truncation self-heals them.';
comment on table chat_message_swipes is
  'Alternate model replies for one message. The selected swipe is what the transcript reads as; the others are kept so the choice is reversible.';
comment on table chat_message_images is
  'Full-resolution images attached to a chat message. Disposable working context, never part of the canonical record — hence its own volume outside the nightly backup.';
comment on table chat_message_thumbnails is
  'Downscaled previews for the chat list. Reconstructible from chat_message_images, and reaped on the same 30-day window.';
comment on table chat_turns is
  'Durable, server-owned chat turns. A turn is claimed here before it runs, so a process that dies mid-answer leaves an "interrupted" row rather than a silently missing reply.';
comment on table chat_sync_points is
  'Rolling-summarisation bookmarks for one chat: the last message a sync pass covered. Deleting one cascades its chunks, and the next pass regenerates them.';
comment on table chat_chunks is
  'Archived transcript chunks for full-turn recall, each with its own embedding. Reached only by an explicit recall_chat_history call, never injected silently.';
comment on table chat_memory_entries is
  'Per-chat "key ideas" digest: what has rolled out of the live window. Upserted by topic_key, so a digest is a bounded set rather than an append-only log.';
comment on table household_memory is
  'Durable, cross-chat facts about the household. Populated only at an explicit archive_chat, never guessed from inactivity.';
comment on table notes is
  'Freeform notes: a title and a body, nothing structured. Also the target of Canvas, calendar links and timer links, which is why it is core rather than optional.';
comment on table folders is
  'Chat folders, with an optional parent for nesting.';
comment on table documents is
  'One row per Markdown document, keyed on its git path. The file in the per-user repo is canonical; this row exists so the assistant can find and summarise it.';
comment on table document_chunks is
  'Per-heading document chunks, each embedded, for semantic and lexical search. Replaced wholesale on every save, because chunk boundaries shift.';
comment on table entities is
  'Canonical people and organisations, derived from sources rather than authored.';
comment on table entity_aliases is
  'Names and addresses an entity is known by, so the same person from an email, a calendar and a school notice resolves to one entity.';
comment on table events is
  'The event spine: one row per sourced occurrence, projected deterministically from email, calendar, purchases and school data. Derived, never authored.';
comment on table lists is
  'Named todo lists, including the official Shopping list. Core by the variance test: four tables point into list_items, so lists cannot be switched off without breaking them.';
comment on table list_items is
  'One row per list entry, with status, priority, due date and an optional aisle section. Referenced by calendar events and timers, which is why the table is core.';
comment on table products is
  'Canonical product records, used to match a shopping item to something previously bought.';
comment on table notion_sync_map is
  'The only place a list item is linked to its Notion page, keyed on (source_table, source_row_id). Minted on first sync; deleting it just means the next edit re-creates the page.';
comment on table product_aliases is
  'Alternative names a product is recognised by, so "cheddar" and "tasty cheese" resolve to one product.';
comment on table recipes_meals is
  'Recipes and meal-plan entries share this table: a recipe row is the template, a meal-plan row is an occurrence with a date.';
comment on table meal_plan_entries is
  'One planned meal: which recipe, on which date, for how many servings.';
comment on table shopping_logs is
  'Purchase history, one row per bought item. Backs the repurchase-pattern questions and links back to the recipe it was bought for.';
comment on table checklists is
  'A named recurring checklist: its schedule window and display metadata. Mounted on the landing deck, so it is core rather than optional.';
comment on table checklist_items is
  'The individual tasks in a checklist, in order.';
comment on table checklist_item_completions is
  'One row per item per occurrence date, so a weekly checklist starts unchecked next week without losing last week.';
comment on table calendar_events is
  'Every calendar occurrence: native events authored here, plus mirrored Cozi, Outlook and Google rows. A mirrored row is derived; a native one is canonical.';
comment on table calendar_google_sync_map is
  'Google Calendar''s incremental sync bookmark and per-calendar state. Losing it costs a full resync, not data.';
comment on table active_timers is
  'Running countdowns. A timer is native state, so its table is core and the poll loop that advances it runs beside the routine dispatcher.';
comment on table scheduled_jobs is
  'Alarms and unattended agent routines. The single dispatcher claims a due job by advancing next_run_at before running it, so a crash skips one firing rather than double-billing.';
comment on table notification_logs is
  'Every push notification attempt and its outcome, so "did it actually send?" is answerable after the fact.';
comment on table prompt_stacks is
  'Ordered context stacks: which slots (date, system, memory, history) reach the model and in what order. Core, because the chat turn resolves one on every message.';
comment on table prompt_stack_slots is
  'The ordered slots of one prompt stack, with their contiguity grouping.';
comment on table prompt_presets is
  'Saved system-prompt snippets the chat settings pane offers.';
comment on table llm_connections is
  'Named text-model connections: provider, model, base URL and an encrypted key. One row is active; the rest are selectable per chat or per task family.';
comment on table image_connections is
  'Named image-generation connections, one active row per purpose.';
comment on table grounding_connections is
  'Named grounded-research connections (Gemini + Google Search, Exa). The active row decides which provider answers a deep_research call.';
comment on table decision_models is
  'Named forced-schema decision models used by classification tasks (email buckets, note tags).';
comment on table vision_images is
  'One row per ingested image: a receipt, document, or scene photo, with its extraction result and cost. RLS-scoped; the raw bytes live on a volume.';
comment on table vision_image_lines is
  'Line items extracted from one image, so a receipt can be reconciled without re-running the model.';
comment on table unstructured_notes is
  'Raw ingested notes with their classifier output. No reader remains in the repository; kept until a purge is decided.';
comment on table sql_audit is
  'One row per run_sql attempt: who, which task, the statement (truncated), and its outcome. Deliberately not granted to the agent, so the agent cannot rewrite its own trail.';
comment on table tool_calls is
  'One row per tool invocation: user, tool, domain, task, outcome and latency. No arguments or results. Backs the Usage page.';
comment on table llm_calls is
  'One row per metered model call, including tokens and cost. RLS-exempt so the household cap can sum across members; no agent grant.';
comment on table analysis_artifacts is
  'Files produced by the Python analysis sandbox, with the chat turn that made them, so a chart can be re-served after the turn ends.';
comment on table python_runs is
  'One row per sandboxed analysis run: the code, its exit status and the resources it used.';
comment on table recovery_checkpoints is
  'Encrypted per-mutation checkpoints written by the recovery worker, so an agent mutation can be inspected or rolled back.';
comment on table recovery_worker_heartbeat is
  'A single row the recovery worker touches while alive, so a stale checkpoint is distinguishable from a slow one.';
comment on table whatsapp_chats is
  'One row per archived WhatsApp conversation.';
comment on table whatsapp_messages is
  'Archived WhatsApp messages with their captions and link previews, searchable after the fact.';
comment on table whatsapp_links is
  'Links extracted from archived messages, so a shared URL is findable without rescanning bodies.';
comment on table whatsapp_media_extracts is
  'Text extracted from archived media (an image''s caption, a document''s body), so attachments are searchable.';

-- ---------------------------------------------------------------------------------------------
-- Column comments: only where the name does not carry the meaning
-- ---------------------------------------------------------------------------------------------

comment on column users.is_admin is
  'May administer the deployment. While nobody is flagged, every member is an admin — a bootstrap rule, not a permission ladder.';
comment on column users.private_sections is
  'May open Urge and Quotes. Deliberately not part of is_admin: an admin need not see anyone''s private sections.';
comment on column users.email is
  'The verified Cloudflare Access identity. Grants nothing on its own; Access must also admit the address at the edge.';
comment on column provider_credentials.ciphertext is
  'encrypted:field-cipher';
comment on column user_credentials.ciphertext is
  'encrypted:field-cipher';
comment on column llm_connections.api_key_ciphertext is
  'encrypted:field-cipher';
comment on column llm_connections.is_active is
  'Exactly one row is the household default. Per-chat and per-task-family overrides name a row rather than changing this.';
comment on column image_connections.api_key_ciphertext is
  'encrypted:field-cipher';
comment on column documents.vector_embed is
  'Document-level embedding. Nullable: saving never depends on an embeddings provider being configured.';
comment on column documents.summary_short is
  'One-sentence summary for the browse list. Nullable, and backfillable, for the same reason as vector_embed.';
comment on column document_chunks.vector_embed is
  'Chunk embedding. Deliberately never encrypted: pgvector must read the raw vector to rank by distance.';
comment on column document_chunks.tags is
  'Chunk-level tags, assigned at save time from the user''s existing vocabulary. Inexact by nature; a nudge, not a guarantee.';
comment on column document_chunks.heading_path is
  'Breadcrumb ("title > h1 > h2") so a chunk read in isolation still says where it came from.';
comment on column chat_chunks.vector_embed is
  'Chunk embedding for full-turn recall. Never encrypted, for the same pgvector reason as document_chunks.';
comment on column unstructured_notes.raw_text is
  'encrypted:field-cipher';
comment on column unstructured_notes.summary_short is
  'encrypted:field-cipher';
comment on column vision_images.cost_usd is
  'What the extraction call cost, in USD. Null when the provider does not report a price.';
comment on column vision_images.doc_type is
  'What the model decided the image is: receipt, invoice, subscription, document or scene. Decides whether the row enters the event spine.';
comment on column llm_calls.reasoning_tokens is
  'Tokens the provider billed as reasoning, reported separately because some vendors price them differently.';
comment on column llm_calls.cache_write_tokens is
  'Tokens written into the provider''s prompt cache on this call.';
comment on column llm_calls.cached_input_tokens is
  'Input tokens served from the provider''s cache, which are billed at a lower rate.';
comment on column llm_calls.turn_id is
  'The chat turn this call belongs to, so a turn''s cost can be summed across rounds.';
comment on column llm_calls.kind is
  'Why the call happened: a live conversation, an unattended routine, or a one-off classification. Only routines are ever capped.';
comment on column calendar_events.external_id is
  'The publisher''s own id, unique per source rather than globally — hence the (source, external_id) key.';
comment on column calendar_events.visibility is
  'shared or private. Not a CHECK constraint, so the vocabulary is enforced by the tools rather than the column.';
comment on column calendar_events.source is
  'cozi, outlook, google or native. Everything but native is a mirror: derived, prunable, and not the canonical record.';
comment on column scheduled_jobs.classification is
  'alarm (a reminder that fires) or agent_routine (an unattended wake-up of the reasoning loop).';
comment on column scheduled_jobs.status is
  'active, completed, cancelled, or capped. Capped is distinct from cancelled so the household can tell a budget trip from a person.';
comment on column scheduled_jobs.next_run_at is
  'The instant this job is next due. The dispatcher advances it before running, so a crash skips one firing rather than double-firing.';
comment on column checklist_item_completions.occurrence_date is
  'The local date the checklist occurrence belongs to. This is why a weekly checklist starts unchecked next week.';
comment on column list_items.section is
  'The aisle or section this item was classified into, drawn from its own list''s section_order.';
comment on column list_items.estimated is
  'Set when a classifier guessed rather than a person typed, so the UI can distinguish them.';
comment on column products.buying_unit is
  'The unit a product is normally bought in (a punnet, a 500g pack), used when matching a shopping line to it.';
comment on column products.unit_factors is
  'How package sizes convert to a base unit, so "2 x 500g" and "1kg" compare equal.';
comment on column products.pantry is
  'Whether this is a staple assumed to be at home, which keeps it off the shopping list by default.';
comment on column notion_sync_map.source_table is
  'Which local table the linked row lives in. Today only list_items; the pair with source_row_id is what makes the link one-to-one.';
comment on column notion_sync_map.notion_page_id is
  'The Notion page this row mirrors. Unique, so two local rows cannot claim one page — the bug that produced duplicate adoption before the constraint existed.';
comment on column entities.kind is
  'person or organisation. Decides which canonical-name normaliser applies.';
comment on column events.source is
  'Which projection produced this row (email, calendar, purchase, seqta_contacts). The spine mirrors sources; it never authors an event.';
comment on column tool_calls.domain_id is
  'The plugin domain the tool belonged to at call time, kept so Usage can group by domain even after a package is renamed.';
comment on column sql_audit.unattended is
  'True when the call ran under an unattended routine, where run_sql forces a read-only transaction.';
comment on column sql_audit.task_id is
  'The turn or routine this call belongs to, which is what makes a recovery checkpoint targeted rather than guesswork.';
comment on column applied_migrations.plugin_id is
  'Which package a migration file belongs to; ''core'' for db/migrations/. Keyed with filename because both directories can contain the same filename.';
comment on column plugin_assets.droppable is
  'Tables only. False when a surviving table has an FK into this one, so a purge empties rather than drops it.';
comment on column plugin_assets.purge_order is
  'Tables only. Leaves first: a child table deletes its rows before its parent does.';
comment on column plugin_data_version.version is
  'The package''s declared version at its last successful boot. A build older than this refuses to load.';
comment on column whatsapp_messages.sender_jid is
  'The WhatsApp JID of the sender: a phone-number-shaped identity, not a household member id.';
comment on column chat_turns.status is
  'running, completed or interrupted. An interrupted turn is terminal and resendable; nothing is silently re-run.';
comment on column chat_memory_entries.topic_key is
  'The model-chosen key a digest upserts on, so a chat''s key ideas stay a bounded set instead of growing per sync.';
comment on column prompt_stacks.is_builtin is
  'True for the seeded stacks owned by the non-human system row, which are visible but not editable.';
comment on column grounding_connections.kind is
  'Which provider answers a grounded call: gemini-grounding or exa. Decides which credential is resolved.';
comment on column decision_models.provider is
  'The adapter that runs this decision model. Separate from the text-model connections because a classifier usually wants a cheaper model.';

commit;
