/**
 * @file plugins/checklists/src/index.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * Personal checklists with a day-of-week + time-of-day deployment window. They surface on the
 * daily brief (the landing screen's Today area) only while active, and tick state resets on the
 * next occurrence. No background job: the read path evaluates the schedule against the request
 * time, so there is nothing to start or reconcile.
 *
 * @api-declaration
 * info — plugin identity
 * registerTools(deps) — returns [list_checklists, create_checklist, update_checklist,
 *   delete_checklist, complete_checklist_item]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createListChecklistsTool } from './listChecklistsTool.js';
import { createCreateChecklistTool } from './createChecklistTool.js';
import { createUpdateChecklistTool } from './updateChecklistTool.js';
import { createDeleteChecklistTool } from './deleteChecklistTool.js';
import { createCompleteChecklistItemTool } from './completeChecklistItemTool.js';

export const info = {
  id: 'checklists',
  name: 'Checklists',
  description:
    'Personal checklists that appear on the daily brief on scheduled days and times, then disappear when their window closes.',
  version: '1.0.0',
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [
    createListChecklistsTool(),
    createCreateChecklistTool(deps.settings),
    createUpdateChecklistTool(),
    createDeleteChecklistTool(),
    createCompleteChecklistItemTool(),
  ];
}
