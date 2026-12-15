/**
 * @file plugins/notion/src/index.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The Notion sync add-on: doc/spec.md §6.4's gateway, in both directions. It mirrors the workspace's
 * Lists to one Notion workspace and adopts what changed there — checking an item off in Notion, or
 * typing a new one straight into the data source.
 *
 * **Why this is an add-on and Lists is not.** Lists is core: four core tables hold foreign keys into
 * `list_items`, recipes writes it directly, and the shopping list is a core surface, so turning it
 * off is not a state anyone wants (docs/modularity.md §1). Notion is a *connection* to somebody
 * else's service, optional by nature, and the doc's connector rule says the add-on is the connector.
 * This package is that connector's code: the client, the outbound mirror, the inbound poll, and the
 * per-member connection the Settings page saves.
 *
 * **It acts on core, and that is the point.** A plugin may extend or change any core capability; it
 * may not import a sibling package (docs/modularity.md §6, rule 2). So Lists does not import this
 * package and this package does not import Lists. The two meet at
 * `@dibbler/orchestrator/list-item-events`, a core registry Lists notifies and this package
 * subscribes to — the direction the rule allows, with no edge between the packages.
 *
 * It contributes **no tools**. Everything it does is either a mirror of a write that already
 * happened or a poll; nothing here is something the model calls, so `registerTools` returns `[]` and
 * the manifest stays free of a domain the model cannot act on. That is the same answer `seqta` gives.
 *
 * @api-declaration
 * info — plugin identity, the two per-member values it reads, and the table it owns
 * registerTools(deps) — [] (this package contributes no tools)
 * startBackgroundJobs(deps) — subscribes to list-item changes and starts the inbound poll; returns a
 *   stop function that does both
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a client that calls Notion, and Postgres-backed stores)
 *     state_ownership: [the list-item subscription and the reconciliation timer]
 *     external_io:     [Notion API, Postgres]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { log } from '@dibbler/orchestrator/logger';
import { subscribeToListItems } from '@dibbler/orchestrator/list-item-events';
import { createNotionResolver } from './resolver.js';
import { notionListItemHandler } from './sync.js';
import { startNotionReconcileLoop } from './reconcile.js';

/** Imperceptible for an install, and cheap: one data-source query per connected member. */
const NOTION_POLL_INTERVAL_MS = 30_000;

export const info = {
  id: 'notion',
  name: 'Notion sync',
  description:
    'Mirrors the deployment Lists to a Notion data source and adopts items and completions made there.',
  config: [
    {
      key: 'notion_token',
      kind: 'secret',
      scope: 'member',
      required: true,
      label: 'Notion integration token',
      help: 'notion.so/my-integrations → your integration → Internal Integration Secret. Share the data source with it too.',
      write: 'custom',
    },
    {
      key: 'notion_lists_data_source_id',
      kind: 'internal',
      scope: 'member',
    },
  ],
  // No `settingKeys`. The two household names this feature used before 0099
  // (`notion_owner_user_id`, `notion_lists_data_source_id`) have no reader — the connection is
  // per-member now — so declaring them here would re-open a write path to a setting nothing
  // consults. They are declared under `purge` instead, which is where "this is ours and may be
  // removed" belongs.
  version: '1.0.0',
  // Opted into the Settings checkbox: an install may not want a Notion mirror at all, and it is a
  // connection to an outside service — the clearest kind of add-on (docs/modularity.md §1).
  checkbox: true,
  surfaces: {
    tools: false,
    jobs: { disposable: true },
  },
  // What a purge removes. `notion_sync_map` is the identity map between a list_items row and its
  // Notion page; dropping it loses the association, not the items (they are Lists', and stay).
  purge: {
    tables: ['notion_sync_map'],
    settings: ['notion_owner_user_id', 'notion_lists_data_source_id'],
    userCredentials: ['notion_token'],
    userIntegrationSettings: ['notion_lists_data_source_id'],
  },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

/** No tools: the mirror is invisible to the model. See the file header. */
export async function registerTools(_deps: PluginDeps): Promise<RegisteredTool[]> {
  return [];
}

/**
 * Two jobs behind one stop function.
 *
 * The **subscription** is the outbound half: Lists notifies, this mirrors. The **poll** is the
 * inbound half: it adopts completions and pages created in Notion. Both must stop when the add-on is
 * disabled — the poll obviously, and the subscription because a disabled package that kept mirroring
 * would be exactly the half-state the checkbox exists to prevent.
 */
export async function startBackgroundJobs(deps: PluginDeps): Promise<() => void> {
  const resolver = createNotionResolver({
    userCredentials: deps.userCredentials,
    userIntegrationSettings: deps.userIntegrationSettings,
  });

  const unsubscribe = subscribeToListItems(notionListItemHandler(deps.db, resolver));

  const stopPoll = startNotionReconcileLoop(
    deps.db,
    resolver,
    () => deps.userCredentials.listUsersWith('notion_token'),
    NOTION_POLL_INTERVAL_MS,
  );

  log.info('notion sync: mirroring list-item changes and polling every 30 second(s)');

  return () => {
    unsubscribe();
    stopPoll();
  };
}
