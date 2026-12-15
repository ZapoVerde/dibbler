/**
 * @file orchestrator/src/server/httpServer.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the HTTP server's dependency contract and bootstrap
 * @description
 * This path has been the orchestrator's HTTP surface for the whole life of the project, and other
 * code (index.ts, verification fixtures) imports from it by name. Rather than rewrite those
 * callers, it stays as a two-line façade: the dependency contract and the bootstrap are re-exported
 * from the modules that now own them.
 *
 * Everything that used to live here has moved, one domain at a time:
 *
 *   httpUtils.ts                 request body reading, auth, JSON/static responses
 *   http/deps.ts                 HttpServerDeps
 *   http/server.ts               the listener
 *   http/routes/registry.ts      the ordered registry (this *is* the routing table)
 *   http/routes/*Routes.ts       one fragment per family
 *   chatTurn*.ts                 the synchronous chat turn, split by phase
 *   handleChatCompletions.ts     that turn's sequence
 *   coreRoutes.ts                whoami, timezone, attachment extract
 *   school/                      the School tab and its SEQTA routes
 *   admin/                       the admin settings, connections, OAuth and members
 *   vision/                      the Vision page and its ingest
 *   … and one module per remaining family (chat, folders, github, compat, artifacts, email)
 *
 * This file must not accumulate implementation again. A new route belongs in the fragment that
 * matches its family; a new dependency belongs on HttpServerDeps; a new helper belongs wherever
 * its responsibility puts it. The façade exists so callers do not have to care that arrangement
 * changed, not as a place to put things that are hard to place.
 *
 * @api-declaration
 * startHttpServer(deps) — binds and listens on deps.port, returns the underlying http.Server
 * HttpServerDeps — the full dependency contract
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { startHttpServer } from './http/server.js';
export type { HttpServerDeps } from './http/deps.js';
