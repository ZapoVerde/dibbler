/**
 * @file plugins/lists/src/index.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects: an `info` object and an async `registerTools`.
 * These tools need no LLM/embeddings/cipher provider beyond `add_list_item`'s best-effort section
 * classification (classifySection.ts); everything else is ctx.db/ctx.userId supplied per-call.
 *
 * **Lists is core, and it owns no external mirror.** `list_items` is referenced by four core tables,
 * recipes writes it directly, and the shopping list is a core surface, so turning this off is not a
 * state anyone wants (docs/modularity.md §1). The Notion mirror that used to live here is
 * `plugins/notion` now: it subscribes to @dibbler/orchestrator/list-item-events, which these tools
 * notify after a write commits. The direction matters — a package may act on core, and this is core
 * announcing a change without knowing who listens. Nothing here imports a sibling package, and
 * nothing here knows whether Notion is connected at all.
 *
 * @api-declaration
 * info — plugin identity; no checkbox (core by intent), no background jobs
 * registerTools(deps) — returns [create_list, add_list_item, complete_list_item, get_list_items,
 *   update_list_item, set_list_section_order, delete_list_item, delete_list, get_lists,
 *   get_shopping_list, update_list_settings, set_list_shares]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO)
 *     state_ownership: []
 *     external_io:     [Postgres, via ctx.db; list-item change notifications, in-process]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createCreateListTool } from './createListTool.js';
import { createAddListItemTool } from './addListItemTool.js';
import { createCompleteListItemTool } from './completeListItemTool.js';
import { createGetListItemsTool } from './getListItemsTool.js';
import { createUpdateListItemTool } from './updateListItemTool.js';
import { createSetListSectionOrderTool } from './setListSectionOrderTool.js';
import { createDeleteListItemTool } from './deleteListItemTool.js';
import { createDeleteListTool } from './deleteListTool.js';
import { createGetListsTool } from './getListsTool.js';
import { createGetShoppingListTool } from './getShoppingListTool.js';
import { createUpdateListSettingsTool } from './updateListSettingsTool.js';
import { createSetListSharesTool } from './setListSharesTool.js';

export const info = {
  id: 'lists',
  name: 'Lists',
  description:
    'Named todo lists, plus the official Shopping list that shopping and grocery items belong on by default (unless the user names a different list).',
  // No `checkbox`: lists is core by the variance test (docs/modularity.md §1). Four core tables
  // hold foreign keys into `list_items`, recipes writes it directly, and the share modal is a core
  // component — turning lists off is not a state anyone wants, so no control is drawn for it.
  version: '1.0.0',
  // No background job and no sync-on-enable: the Notion poll that used to run here moved to
  // plugins/notion when the mirror became an add-on. Lists itself is a request/response surface, so
  // there is nothing to catch up on when it is enabled.
  surfaces: { tools: true },
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  // No Notion wiring. A mirror of these rows is a capability built on them, not part of them: the
  // tools below announce changes to @dibbler/orchestrator/list-item-events, and whatever subscribes
  // (plugins/notion today) does its own syncing. Lists neither knows nor imports it.
  return [
    createCreateListTool(),
    createAddListItemTool(deps.llm),
    createCompleteListItemTool(),
    createGetListItemsTool(),
    createUpdateListItemTool(),
    createSetListSectionOrderTool(),
    createDeleteListItemTool(),
    createDeleteListTool(),
    createGetListsTool(),
    createGetShoppingListTool(),
    createUpdateListSettingsTool(),
    createSetListSharesTool(),
  ];
}

