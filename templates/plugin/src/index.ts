/**
 * @file templates/plugin/src/index.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract `orchestrator/src/orchestrator/pluginLoader.ts` expects: an `info` object and an
 * async `registerTools`. This scaffold deliberately starts with one dependency-free tool so the
 * first build, verify and chat call all succeed before you add a database, a route or a view.
 *
 * What to change first:
 *   - the tool name/description in `helloTool.ts` (or replace the file);
 *   - `description` below, which is what the model and the Settings list read;
 *   - `checkbox: true` keeps the package opt-in, so a household can turn it off.
 *
 * What this file must not do: reach for the field cipher, the raw pool or another package's
 * tables. A package sees `deps.db`/`deps.settings`/`deps.credentials` and the caller's identity
 * through the per-call context, which is what keeps RLS and the key registry honest.
 *
 * @api-declaration
 *   info — plugin identity and what surfaces it contributes
 *   registerTools(deps) — returns the tools this package adds to chat
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools; the tools do IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createHelloTool } from './helloTool.js';

export const info = {
  id: '__PLUGIN_ID__',
  name: '__PLUGIN_NAME__',
  description: '__PLUGIN_DESCRIPTION__',
  version: '0.1.0',
  // The PluginInfo contract this package was written against. The loader refuses a package whose
  // declared apiVersion the host does not implement, naming the field rather than failing later.
  apiVersion: '1',
  // Opted into the Settings checkbox: a household may not want this add-on at all.
  checkbox: true,
  surfaces: {
    tools: true,
    // Add `views: [{ type: '<tab type>' }]` here when the package ships `ui/`; until then this is
    // a chat-only add-on and needs no frontend change.
  },
};

export async function registerTools(_deps: PluginDeps): Promise<RegisteredTool[]> {
  return [createHelloTool()];
}
