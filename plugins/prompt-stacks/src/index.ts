/**
 * @file plugins/prompt-stacks/src/index.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — prompt-stacks plugin entry point
 * @description
 * The standard plugin contract (info + registerTools). CRUD and chat selection need only
 * ctx.db/ctx.userId; preview additionally captures deps.db/deps.settings because it calls the same
 * core resolver the live turn uses rather than reimplementing assembly in a second place.
 *
 * @api-declaration
 * info — plugin identity.
 * registerTools(deps) — returns get/create/update/delete, apply, set-default, and preview tools.
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that do IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createApplyPromptStackToChatTool } from './applyPromptStackToChatTool.js';
import { createCreatePromptStackTool } from './createPromptStackTool.js';
import { createDeletePromptStackTool } from './deletePromptStackTool.js';
import { createGetPromptStacksTool } from './getPromptStacksTool.js';
import { createPreviewPromptStackTool } from './previewPromptStackTool.js';
import { createSetDefaultPromptStackTool } from './setDefaultPromptStackTool.js';
import { createUpdatePromptStackTool } from './updatePromptStackTool.js';

export const info = {
  id: 'prompt-stacks',
  name: 'Prompt Stacks',
  description: 'Ordered, reusable prompt stacks: date, system, memory, and history slots assembled in a fixed user-authored order.',
  version: '1.0.0',
  // The PluginInfo contract this package was written against. The loader refuses a package
  // whose declared apiVersion the host does not implement, with a message naming the field.
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [
    createGetPromptStacksTool(),
    createCreatePromptStackTool(),
    createUpdatePromptStackTool(),
    createDeletePromptStackTool(),
    createApplyPromptStackToChatTool(),
    createSetDefaultPromptStackTool(),
    createPreviewPromptStackTool(deps),
  ];
}
