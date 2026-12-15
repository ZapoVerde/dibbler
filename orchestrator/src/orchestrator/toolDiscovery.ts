/**
 * @file orchestrator/src/orchestrator/toolDiscovery.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the tool discovery modules
 * @description
 * The split moved the discovery implementation into ./toolDiscovery/{types,match,tools,registry}.ts
 * along its role fault line: the shared vocabulary, the pure grouping/scoring rules, the two tool
 * handlers, and the stateful owner of the turn-scoped active set. This file only composes them back
 * into the surface server/chatTurnPreparation.ts, agentRoutineDispatch.ts and toolCapabilities.ts
 * already import, so no caller had to change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the split
 * separated; put new behaviour in the module that owns it and re-export the name.
 *
 * @api-declaration
 * Same names as before the split: LIST_TOOLS_NAME / LOAD_TOOLS_NAME, TurnToolCatalogEntry /
 * TurnToolRegistry, and createTurnToolRegistry(registry, initialNames?)
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export { LIST_TOOLS_NAME, LOAD_TOOLS_NAME } from './toolDiscovery/types.js';
export type {
  TurnToolCatalogEntry,
  TurnToolRegistry,
} from './toolDiscovery/types.js';
export { createTurnToolRegistry } from './toolDiscovery/registry.js';
