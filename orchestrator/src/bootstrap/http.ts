/**
 * @file orchestrator/src/bootstrap/http.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — assembles the HTTP server's dependencies and starts listening
 * @description
 * The final startup phase. It resolves the last three deployment values (admin key, port, public
 * base URL) plus the Cloudflare Access resolver and backup flag, then hands the whole composition
 * to startHttpServer. Nothing here opens a socket itself: server/httpServer.ts owns the listener.
 *
 * The four generation-scoped members of HttpServerDeps (`tools`, `routes`, `projectionSources`,
 * `plugins`) are installed as getters over `tooling.runtime.current()`. That is what lets every
 * existing handler keep reading `deps.tools` while a plugin enable/disable swaps the generation
 * underneath it; no route has to know a registry exists.
 *
 * This phase runs last because the listener must not accept a request before the turn boot sweep
 * and every scheduler exist. The env reads stay at this point deliberately — requireEnv for the
 * admin key can throw, and it has always thrown after the loops started, not before.
 *
 * @api-declaration
 * startHttpPhase(persistence, models, tooling, chat) — resolves access identity and the final env,
 * then calls startHttpServer with every runtime dependency. Throws if DIBBLER_ADMIN_API_KEY is absent.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads env, constructs access resolver, binds an HTTP listener)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, Postgres via users lookup]
 */

import { startHttpServer } from '../server/httpServer.js';
import type { HttpServerDeps } from '../server/http/deps.js';
import { createChatThemeStore } from '../io/chatThemes/store.js';
import { requireEnv } from './environment.js';
import { createVisionModelResolver } from './modelRuntime.js';
import type { PersistenceContext } from './persistence.js';
import type { ModelRuntime } from './modelRuntime.js';
import type { Tooling } from './tooling.js';
import type { ChatRuntime } from './chatRuntime.js';

export function startHttpPhase(
  persistence: PersistenceContext,
  models: ModelRuntime,
  tooling: Tooling,
  chat: ChatRuntime,
): void {
  const { db, memberOpsDb, settings, credentials, userCredentials, userGithubSettings, userIntegrations, userIntegrationSettings, oauthState, apiKeys, accessIdentity } = persistence;

  const adminApiKey = requireEnv('DIBBLER_ADMIN_API_KEY');
  const port = Number(process.env.DIBBLER_ORCHESTRATOR_PORT ?? 8787);
  // Where other containers on traefik-net (e.g. Open WebUI) actually reach this service — see
  // docker-compose.yml's container_name. Only used to fill in the OpenAPI spec's `servers` entry.
  const publicBaseUrl = process.env.DIBBLER_ORCHESTRATOR_BASE_URL ?? 'http://dibbler-orchestrator:8787';
  // Not a secret (principles.md §12) — just tells the frontend whether the backup/ sidecar
  // (docker-compose.yml) has real credentials yet, so it can warn instead of silently having no
  // offsite backup. Set alongside the real DIBBLER_BACKUP_S3_*/AGE_PUBLIC_KEY vars, never read
  // by this process beyond this boolean (those secrets stay scoped to the backup container only).
  const backupConfigured = process.env.DIBBLER_BACKUP_CONFIGURED === 'true';

  const initial = tooling.runtime.current();
  const deps: HttpServerDeps = {
    llm: models.llm,
    db,
    ...(memberOpsDb ? { memberOpsDb } : {}),
    embeddings: models.embeddings,
    embeddingSpaces: models.embeddingSpaces,
    tools: initial.tools,
    routes: initial.routes,
    projectionSources: initial.projectionSources,
    pluginState: tooling.pluginState,
    pluginVersions: tooling.pluginVersions,
    plugins: initial.plugins,
    applyPluginEnablement: tooling.applyPluginEnablement,
    apiKeys,
    accessIdentity,
    chats: chat.chats,
    adminApiKey,
    credentials,
    userCredentials,
    userGithubSettings,
    whatsappBridge: chat.whatsappBridge,
    whatsappBridgeToken: process.env.DIBBLER_WHATSAPP_BRIDGE_TOKEN,
    userIntegrations,
    userIntegrationSettings,
    oauthState,
    settings,
    llmConnections: models.llmConnections,
    imageConnections: models.imageConnections,
    groundingConnections: models.groundingConnections,
    visionConnections: models.visionConnections,
    artifacts: models.artifacts,
    visionCatalog: models.visionCatalog,
    llmForVisionModel: createVisionModelResolver({ visionConnections: models.visionConnections, db, settings }),
    visionStore: models.visionStore,
    visionImageDir: models.visionImageDir,
    chatImageStore: models.chatImageStore,
    chatThemes: createChatThemeStore(db),
    chatThemeStore: models.chatThemeStore,
    modelName: 'dibbler',
    port,
    publicBaseUrl,
    backupConfigured,
    chatTurns: chat.chatTurns,
    turnCoordinator: chat.turnCoordinator,
    turnLive: chat.turnLive,
  };

  // These four are generation-scoped. Getter properties keep every existing `deps.tools` /
  // `deps.routes` read on the current generation without threading a registry through each handler.
  // A request that already reached a handler keeps the route object it matched, and a turn keeps the
  // registry it captured; only the next lookup sees a swap.
  Object.defineProperties(deps, {
    tools: { get: () => tooling.runtime.current().tools, enumerable: true },
    routes: { get: () => tooling.runtime.current().routes, enumerable: true },
    projectionSources: { get: () => tooling.runtime.current().projectionSources, enumerable: true },
    plugins: { get: () => tooling.runtime.current().plugins, enumerable: true },
  });

  startHttpServer(deps);
}
