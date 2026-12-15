/**
 * @file orchestrator/src/server/openApiToolServer.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — façade over the two modules that carry the OpenAPI tool surface
 * @description
 * The OpenAPI tool surface for external callers (Open WebUI's "OpenAPI tool server" connection type,
 * or any other OpenAPI-aware client). It used to be a single file declaring two architectural roles —
 * a pure spec derivation and an IO invocation — which principles.md §8 calls a defect. Each now
 * lives in the module that names it, and this path stays the import boundary the callers already use
 * (compatRoutes.ts, whatsappRoutes.ts, verify-openapi-tools.mjs):
 *
 *   openApiSpec.ts       buildOpenApiSpec, OpenApiSpec — the pure transform of tool definitions
 *   toolInvocation.ts    invokeTool, ToolInvocationResult — the scoped, metered execution
 *
 * This is a second, additive front door onto the exact same ToolRegistry httpServer.ts's own
 * /v1/chat/completions already dispatches into — not a replacement for it. That existing path stays
 * Dibbler's own reasoning loop calling its own tools; this path lets an *external* caller's own
 * model decide when to call one directly, bypassing runTurn entirely. Both halves' reasoning lives
 * in their own module preambles.
 *
 * This file must not accumulate implementation again. A change to the document belongs in
 * openApiSpec.ts; a change to how a tool is run belongs in toolInvocation.ts.
 *
 * @api-declaration
 * buildOpenApiSpec(definitions, baseUrl) — re-exported from openApiSpec.ts
 * OpenApiSpec — re-exported from openApiSpec.ts
 * invokeTool(db, tools, userId, name, args) — re-exported from toolInvocation.ts
 * ToolInvocationResult — re-exported from toolInvocation.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { buildOpenApiSpec } from './openApiSpec.js';
export type { OpenApiSpec } from './openApiSpec.js';
export { invokeTool } from './toolInvocation.js';
export type { ToolInvocationResult } from './toolInvocation.js';
