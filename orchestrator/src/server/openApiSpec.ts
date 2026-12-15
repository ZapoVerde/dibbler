/**
 * @file orchestrator/src/server/openApiSpec.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — derives the OpenAPI document for the registered tools
 * @description
 * One half of the OpenAPI tool surface (the other half — invokeTool — is IO and lives in
 * toolInvocation.ts, re-exported through openApiToolServer.ts). This file turns tool definitions
 * into data; it reads nothing, writes nothing, and knows nothing about who is calling.
 *
 * buildOpenApiSpec needs no authoring: ToolDefinition.parameters is already JSON Schema, which
 * OpenAPI 3.1 adopted directly, so every registered tool becomes one POST path mechanically.
 *
 * @api-declaration
 * buildOpenApiSpec(definitions, baseUrl) — pure; one POST path per tool definition
 * OpenApiSpec — the OpenAPI document shape this module returns
 *
 * @contract
 *   assertions:
 *     purity:          pure (input in, derived output out — no IO, no settings access)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ToolDefinition } from '../io/llm/types.js';

export interface OpenApiSpec {
  openapi: string;
  info: { title: string; version: string };
  servers: { url: string }[];
  paths: Record<string, unknown>;
  components: { securitySchemes: Record<string, unknown> };
}

export function buildOpenApiSpec(definitions: ToolDefinition[], baseUrl: string): OpenApiSpec {
  const paths: Record<string, unknown> = {};
  for (const def of definitions) {
    paths[`/${def.name}`] = {
      post: {
        operationId: def.name,
        summary: def.description,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: def.parameters } },
        },
        responses: {
          '200': { description: 'Tool result', content: { 'application/json': { schema: {} } } },
        },
        security: [{ bearerAuth: [] }],
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: { title: 'Dibbler Tools', version: '1.0.0' },
    servers: [{ url: baseUrl }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    },
  };
}
