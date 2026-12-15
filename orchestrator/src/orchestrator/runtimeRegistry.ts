/**
 * @file orchestrator/src/orchestrator/runtimeRegistry.ts
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — the swappable surface a plugin enablement change replaces
 * @description
 * A generation is everything about the tool surface that used to be fixed at boot: the registry,
 * the composed route list, the event-spine sources, the package snapshot the catalogues read, and
 * the stop functions for background jobs. Building one is side-effect-free until its jobs start,
 * which is what lets an enablement change build a candidate first and swap only after it succeeds.
 *
 * The holder is deliberately tiny: readers call `current()` on every request or tick rather than
 * capturing a generation, so a swap is visible to the next unit of work and invisible to one
 * already in flight. The old generation stays valid until its last turn finishes; nothing here
 * invalidates a reference someone is already holding.
 *
 * One process owns this. A second orchestrator replica would need a shared invalidation
 * (`LISTEN/NOTIFY` or a generation column checked per request) before this design is cluster-wide.
 *
 * @api-declaration
 * RuntimeGeneration — { id, tools, routes, projectionSources, plugins, jobs }
 * RuntimeRegistry — .current(), .replace(next)
 * createRuntimeRegistry(initial) — a holder with one generation
 *
 * @contract
 *   assertions:
 *     purity:          pure (holds a reference; reads and replaces it)
 *     state_ownership: [the current generation reference]
 *     external_io:     []
 */

import type { DiscoveredPlugin } from './pluginLoader.js';
import type { ProjectionSource } from '../io/projectionSources.js';
import type { Route } from '../server/http/routes/route.js';
import type { ToolRegistry } from './toolRegistry.js';

export interface RuntimeGeneration {
  /** Monotonic per process. Returned to an admin save so a client can tell one apply from another. */
  id: number;
  tools: ToolRegistry;
  routes: readonly Route[];
  projectionSources: readonly ProjectionSource[];
  /** Every package the loader saw for this generation, including disabled and failed ones. */
  plugins: readonly DiscoveredPlugin[];
  /** Stop functions for the jobs this generation started, keyed by manifest id. */
  jobs: Map<string, () => void>;
}

export interface RuntimeRegistry {
  current(): RuntimeGeneration;
  replace(next: RuntimeGeneration): void;
}

export function createRuntimeRegistry(initial: RuntimeGeneration): RuntimeRegistry {
  let current = initial;
  return {
    current: () => current,
    replace: (next) => {
      current = next;
    },
  };
}
