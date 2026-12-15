/**
 * @file orchestrator/src/orchestrator/toolDiscovery/registry.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — the turn-scoped subset of a registry, plus the two tools
 *   that let the model grow it
 * @description
 * Every chat turn starts from the everyday set (defaultToolSet.ts) rather than the whole registry.
 * This module wraps a registry in that active subset and adds `list_tools` / `load_tools` when
 * there is anything left to load. The active-name Set is the state this module owns; the tool
 * handlers in ./tools.ts close over it through `activate`, and loop.ts simply recomputes
 * definitions() on every round — so a load_tools call in round N makes its schemas visible in round
 * N+1 without the loop needing to know anything about discovery. No reasoning moves into the
 * harness: the model still decides which tool to call (principles.md §2); load_tools only
 * changes what it is offered next.
 *
 * The outer registry is the chat's hard allow-list, applied by filterToolRegistry before this
 * wrapper. activate() therefore cannot add a tool outside that list, and hidden tools are absent
 * from catalog() entirely. A chat with tool_names: [] gets no tools and no meta-tools.
 *
 * @api-declaration
 * createTurnToolRegistry(registry, initialNames?) — a ToolRegistry whose definitions() is the
 *   active set + meta-tools while anything remains unloaded; .activate(names) grows the set and
 *   returns what actually became active; .catalog() adds `loaded` to every entry
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns the per-turn active-name set)
 *     state_ownership: [the active tool-name set]
 *     external_io:     []
 */

import type { RegisteredTool, ToolRegistry } from '../toolRegistry.js';
import { createListToolsTool, createLoadToolsTool } from './tools.js';
import type { TurnToolCatalogEntry, TurnToolRegistry } from './types.js';

export function createTurnToolRegistry(
  registry: ToolRegistry,
  initialNames?: readonly string[],
): TurnToolRegistry {
  const entries = registry.catalog();
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const defaults = entries.filter((entry) => entry.defaultEnabled).map((entry) => entry.name);
  // A registry with no known defaults is not the production registry (a verification fixture with
  // one synthetic echo tool, say). Starting it empty would make every existing fixture fail with
  // no tools at all, so fall back to the whole tiny registry; a real registry always has matches.
  const initial = initialNames === undefined
    ? (defaults.length > 0 ? defaults : entries.map((entry) => entry.name))
    : initialNames;
  const active = new Set(initial.filter((name) => byName.has(name)));

  const needsDiscovery = (): boolean => active.size < entries.length;

  const activate = (names: string[]): string[] => {
    const loaded: string[] = [];
    for (const name of names) {
      if (!byName.has(name) || active.has(name)) continue;
      active.add(name);
      loaded.push(name);
    }
    return loaded;
  };

  const discoveryTools: RegisteredTool[] = entries.length === 0
    ? []
    : [
        createListToolsTool(entries, active),
        createLoadToolsTool(entries, active, activate),
      ];
  const discoveryByName = new Map(discoveryTools.map((tool) => [tool.definition.name, tool]));

  const catalog = (): TurnToolCatalogEntry[] =>
    entries.map((entry) => ({ ...entry, loaded: active.has(entry.name) }));

  return {
    definitions: () => [
      ...registry.definitions().filter((definition) => active.has(definition.name)),
      ...(needsDiscovery() ? discoveryTools.map((tool) => tool.definition) : []),
    ],
    get: (name: string) => {
      if (needsDiscovery()) {
        const meta = discoveryByName.get(name);
        if (meta) return meta;
      }
      return active.has(name) ? registry.get(name) : undefined;
    },
    catalog,
    activate,
  };
}
