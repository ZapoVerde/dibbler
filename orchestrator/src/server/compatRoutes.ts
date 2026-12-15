/**
 * @file orchestrator/src/server/compatRoutes.ts
 * @stamp 2026-11-06
 * @architectural-role IO Wrapper — the OpenAI-compatible model listing and the OpenAPI tool surface
 * @description
 * GET /v1/models, GET /v1/tools/openapi.json and POST /v1/tools/:name. These are the routes that
 * exist so a *different* client can talk to Dibbler: an OpenAI-API client lists models here, and
 * an OpenAPI-aware caller (Open WebUI's "OpenAPI tool server" connection type, or anything else
 * that speaks OpenAPI) invokes one registered tool directly.
 *
 * The tool route bypasses runTurn entirely — the caller's own model already decided which tool and
 * with what arguments, so there is no reasoning left for Dibbler to do. Same Bearer-key auth and
 * same RLS scoping regardless of which front door a call came through; openApiToolServer.ts owns
 * both the spec and the invocation, including the call context the usage gate requires.
 *
 * /v1/models falls back to the static configured model name when the live catalog cannot be
 * reached. That is a deliberate degradation, not an error: an OpenAI client that cannot list
 * models cannot start a conversation at all, and the configured model is always a valid answer.
 *
 * @api-declaration
 * handleModels(res, deps) — GET /v1/models
 * handleToolCatalog(req, res, deps) — GET /v1/tools (the discovery metadata the frontend's
 *   per-chat picker groups by domain and uses to know the everyday default set)
 * handleOpenApiSpec(res, deps) — GET /v1/tools/openapi.json
 * handleToolInvoke(req, res, deps, toolName) — POST /v1/tools/:name
 *
 * @contract
 *   assertions:
 *     purity:          impure (provider model listing, tool invocation via Postgres)
 *     state_ownership: []
 *     external_io:     [LLM provider catalog, Postgres (via the invoked tool)]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import { log } from '../io/logger.js';
import type { PostgresClient } from '../io/postgres.js';
import type { LlmProvider } from '../io/llm/types.js';
import type { ToolRegistry } from '../orchestrator/toolRegistry.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';
import { buildOpenApiSpec, invokeTool } from './openApiToolServer.js';
import { buildModelsList } from './openai.js';

export interface CompatRouteDeps {
  db: PostgresClient;
  /** The boot-time provider — its optional listModels is what makes /v1/models dynamic. */
  llm: LlmProvider;
  /** The label used when the provider cannot list its own models. */
  modelName: string;
  tools: ToolRegistry;
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
  /** Where this server is externally reachable from — fills the OpenAPI spec's `servers` entry.
   *  Defaults to http://localhost:<port> when unset. */
  publicBaseUrl?: string;
  port: number;
}

export async function handleModels(res: ServerResponse, deps: CompatRouteDeps): Promise<void> {
  if (deps.llm.listModels) {
    try {
      const models = await deps.llm.listModels();
      sendJson(res, 200, buildModelsList(models.map((m) => m.id)));
      return;
    } catch (err) {
      log.error('failed to fetch live model catalog, falling back to the static entry', err);
    }
  }
  sendJson(res, 200, buildModelsList([deps.modelName]));
}

/** The auth-gated discovery view: every non-hidden tool, its domain, and whether it is in the
 *  everyday default set. The frontend's per-chat picker uses this instead of scraping names out
 *  of the OpenAPI spec, and the same metadata drives list_tools and the capability note. */
export async function handleToolCatalog(
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompatRouteDeps,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  sendJson(res, 200, {
    tools: deps.tools.catalog().map((entry) => ({
      name: entry.name,
      description: entry.description,
      domain: { id: entry.domain.id, name: entry.domain.name },
      defaultEnabled: entry.defaultEnabled,
    })),
  });
}

export async function handleOpenApiSpec(res: ServerResponse, deps: CompatRouteDeps): Promise<void> {
  const baseUrl = `${deps.publicBaseUrl ?? `http://localhost:${deps.port}`}/v1/tools`;
  sendJson(res, 200, buildOpenApiSpec(deps.tools.definitions(), baseUrl));
}

export async function handleToolInvoke(
  req: IncomingMessage,
  res: ServerResponse,
  deps: CompatRouteDeps,
  toolName: string,
): Promise<void> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return;
  }
  if (!toolName) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  let args: unknown;
  try {
    args = await readJsonBody(req);
  } catch (err) {
    sendBodyReadError(res, err);
    return;
  }

  const { status, body } = await invokeTool(deps.db, deps.tools, userId, toolName, args);
  sendJson(res, status, body);
}
