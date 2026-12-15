/**
 * @file orchestrator/src/orchestrator/toolDiscovery/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the tool-discovery vocabulary: meta-tool names, the
 *   turn-scoped catalogue shapes, and the argument/domain types the other modules pass around
 * @description
 * The names and shapes the discovery path shares, with no behaviour behind them. Splitting them out
 * lets match.ts, tools.ts and registry.ts depend on one declaration rather than on each other.
 *
 * `TurnToolCatalogEntry` is a catalogue entry plus whether this turn has loaded it; the loaded flag
 * is derived from the active set, never stored on the registry. `TurnToolRegistry` is the turn
 * wrapper's surface: definitions() narrowed to the active set, `get()` resolving loaded and
 * meta-tools, `catalog()` annotating every entry with `loaded`, and `activate()` growing the set.
 *
 * `DomainGroup`, `ListToolsArgs` and `LoadToolsArgs` were module-private before the split. They are
 * exported here only so match.ts and tools.ts can name the values they already produce; the
 * compatibility façade does not re-export them, so the public surface is unchanged.
 *
 * @api-declaration
 * LIST_TOOLS_NAME / LOAD_TOOLS_NAME — the meta-tool names, for tests and instrumentation
 * TurnToolCatalogEntry — a ToolCatalogEntry plus the turn's `loaded` flag
 * TurnToolRegistry — a ToolRegistry with catalog() carrying `loaded` and activate(names)
 * DomainGroup, ListToolsArgs, LoadToolsArgs — internal shapes shared by the split modules
 * MAX_LIST_RESULTS / MAX_QUERY_RESULTS — the truncation caps for list_tools and query loads
 *
 * @contract
 *   assertions:
 *     purity:          pure (constants and type declarations only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ToolCatalogEntry, ToolDomain, ToolRegistry } from '../toolRegistry.js';

export const LIST_TOOLS_NAME = 'list_tools';
export const LOAD_TOOLS_NAME = 'load_tools';

/** How many rows list_tools returns before truncating, so one vague query cannot flood the turn. */
export const MAX_LIST_RESULTS = 40;
/** How many tools a query-based load_tools activates. Exact names and domains are explicit. */
export const MAX_QUERY_RESULTS = 5;

export interface TurnToolCatalogEntry extends ToolCatalogEntry {
  loaded: boolean;
}

export interface TurnToolRegistry extends ToolRegistry {
  catalog(): TurnToolCatalogEntry[];
  activate(names: string[]): string[];
}

export interface DomainGroup {
  domain: ToolDomain;
  total: number;
  loaded: number;
}

export interface ListToolsArgs {
  domain?: string;
  query?: string;
}

export interface LoadToolsArgs {
  names?: string[];
  domain?: string;
  query?: string;
}
