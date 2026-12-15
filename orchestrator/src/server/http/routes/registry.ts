/**
 * @file orchestrator/src/server/http/routes/registry.ts
 * @stamp 2026-11-11
 * @architectural-role Orchestrator — compatibility façade over the composed route registry
 * @description
 * The registry used to live here as a module-level constant. It cannot, now that a package may
 * contribute routes: the array has to be built after the packages load, so composition moved to
 * orchestrator/pluginRoutes.ts and the composed result is carried on HttpServerDeps.
 *
 * This path stays as the import other code knows (`httpServer.ts` re-exports from here, and
 * verify-http-routing.mjs imports `routes`). `routes` is the core half only — the families whose
 * order is behaviour. The test asserts precedence across core, which is what it was written for;
 * a package's own precedence is the package's, and composeRoutes appends it without reordering.
 *
 * @api-declaration
 * routes — the ordered CORE route families (the package section is appended at boot)
 * dispatch(req, res, deps) — re-exported; the real dispatcher walks the composed registry
 *
 * @contract
 *   assertions:
 *     purity:          pure composition; dispatch is impure because the handlers are
 *     state_ownership: []
 *     external_io:     []
 */

export { CORE_ROUTES as routes, composeRoutes, dispatch } from '../../../orchestrator/pluginRoutes.js';
