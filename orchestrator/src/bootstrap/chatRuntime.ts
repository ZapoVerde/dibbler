/**
 * @file orchestrator/src/bootstrap/chatRuntime.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — assembles durable chat turns and runs the boot sweep
 * @description
 * The sixth startup phase. It builds the API-key map and WhatsApp bridge, the chat session store,
 * and the server-owned turn machinery (store, live projection, coordinator, worker) out of the
 * gated LLM and tool registry. Durable turns are assembled at the composition-root tier because
 * they need the real chat store, the gated provider and the live projection, none of which a plugin
 * may reach.
 *
 * The coordinator's ready() boot sweep runs here, before schedulers start and before the HTTP
 * server listens. That ordering is the point: a client reconnecting straight after a deploy sees
 * `interrupted` rather than a `running` turn whose worker died with the previous process. Nothing
 * is re-run; an interrupted turn is a terminal answer the user can explicitly resend.
 *
 * @api-declaration
 * createChatRuntime(persistence, models, tooling) — api key store, WhatsApp bridge, chat store and
 * the ready()-swept turn coordinator. Throws if DIBBLER_API_KEYS is absent or malformed.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres boot sweep, env, constructs the turn coordinator)
 *     state_ownership: [in-flight turn workers, live turn projection, chat stores]
 *     external_io:     [Postgres, WhatsApp bridge client]
 */

import { createApiKeyStore } from '../server/apiKeyStore.js';
import { createWhatsappBridgeClient } from '../io/whatsappBridge.js';
import { createChatSessionStore } from '../io/chatSessions.js';
import { createChatTurnStore } from '../io/chatTurns.js';
import { createTurnCoordinator } from '../orchestrator/turnCoordinator.js';
import { createTurnLiveProjection } from '../orchestrator/turnLiveProjection.js';
import { createTurnExecutor } from '../server/chatTurnWorker.js';
import type { PersistenceContext } from './persistence.js';
import type { ModelRuntime } from './modelRuntime.js';
import type { Tooling } from './tooling.js';

export interface ChatRuntime {
  /** Re-exported from PersistenceContext for the callers that already read it here. */
  apiKeys: ReturnType<typeof createApiKeyStore>;
  whatsappBridge: ReturnType<typeof createWhatsappBridgeClient>;
  chats: ReturnType<typeof createChatSessionStore>;
  chatTurns: ReturnType<typeof createChatTurnStore>;
  turnLive: ReturnType<typeof createTurnLiveProjection>;
  turnCoordinator: ReturnType<typeof createTurnCoordinator>;
}

export async function createChatRuntime(
  persistence: PersistenceContext,
  models: ModelRuntime,
  tooling: Tooling,
): Promise<ChatRuntime> {
  const { db, settings } = persistence;

  // Authentication lives in the persistence phase now, so a package's routes can resolve the caller
  // before the chat runtime exists. This re-exports it rather than constructing a second store.
  const { apiKeys } = persistence;
  // One bridge for the deployment, one session per member inside it (bridge/whatsapp). Unset is a
  // supported state: the Settings panel reports "not configured" and the ingest route answers 503.
  const whatsappBridge = createWhatsappBridgeClient({
    baseUrl: process.env.DIBBLER_WHATSAPP_BRIDGE_URL,
    token: process.env.DIBBLER_WHATSAPP_BRIDGE_TOKEN,
  });
  const chats = createChatSessionStore(db, models.chatImageStore);

  // Durable, server-owned chat turns (db/migrations/0080_chat_turns.sql). Assembled here, the
  // composition root, for the same reason the dispatch loop is: it needs the real chat store, the
  // gated provider and the live projection, none of which a plugin may reach.
  const chatTurns = createChatTurnStore(db);
  const turnLive = createTurnLiveProjection();
  const turnDeps = {
    chats,
    db,
    llm: models.llm,
    // Read per turn: a durable turn that starts after a plugin enable/disable must use the new
    // registry, while a turn already running keeps the one it captured at preparation time.
    tools: tooling.runtime.current().tools,
    settings,
    llmConnections: models.llmConnections,
    modelName: 'dibbler',
    chatTurns,
    turnLive,
    chatImageStore: models.chatImageStore,
  };
  Object.defineProperty(turnDeps, 'tools', {
    get: () => tooling.runtime.current().tools,
    enumerable: true,
  });
  const turnCoordinator = createTurnCoordinator({
    store: chatTurns,
    projection: turnLive,
    execute: createTurnExecutor(turnDeps),
  });
  await turnCoordinator.ready();

  return { apiKeys, whatsappBridge, chats, chatTurns, turnLive, turnCoordinator };
}
