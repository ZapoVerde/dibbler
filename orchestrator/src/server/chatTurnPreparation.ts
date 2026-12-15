/**
 * @file orchestrator/src/server/chatTurnPreparation.ts
 * @stamp 2026-10-22
 * @architectural-role Orchestrator — the shared pre-flight every persisted chat turn runs before
 *   the model is called
 * @description
 * Resolves which connection a turn runs through and assembles everything runTurn needs from a
 * chat's stored params: the filtered tool registry, the system prompt (either the selected prompt
 * stack's ordered context or the pre-stack date + chat prompt + memory fallback), the
 * live-window-trimmed history, and the model label. Extracted
 * from httpServer.ts's handleChatCompletions because that file is past its size budget and because
 * regeneration (server/handleRegenerate.ts) needs exactly this preparation *without* the user-message
 * write: an existing user row is the prompt there, and the only new row is the assistant variant.
 *
 * Deliberately not here: the user/assistant writes (chatTurnPersistence.ts owns that ordering) and
 * the vision gate (the completions handler owns it, because it depends on the request's images and
 * must run before the user write). This module decides nothing about what a message means — it
 * reads settings, filters a registry and concatenates prompt pieces (principles.md §2/§8).
 *
 * The per-chat profile override is the one piece of connection selection that is not an install
 * setting: a chat can name any profile in DIBBLER_LLM_PROFILES and every turn of that chat runs
 * through a freshly built, gated provider for it. An unknown profile name (a stale override, a
 * profile since removed) falls back to the workspace's active connection rather than failing the
 * turn, and says why in the log (principles.md §11) — the same behavior handleChatCompletions
 * has always had, now in one place both turn paths share.
 *
 * Chat memory (docs/chat-memory.md) applies only to a persisted chat: a stateless caller (Open
 * WebUI's traffic, no chat_id) gets exactly what it sent, untrimmed, with no memory injection.
 *
 * @api-declaration
 * resolveTurnLlm(deps, sessionParams, chatId?) — the LlmProvider + default model label for this
 *   turn: the chat's own profile override when it names a known profile, otherwise deps.llm.
 *   chatId is only used to attribute the unknown-profile fallback in the log.
 * prepareChatTurn({ deps, userId, chatId, sessionParams, toolNames, messagesForLlm, turnLlm,
 *   turnDefaultModel, reasoningHistory, modelOverride, promptStackId }) — { sessionTools,
 *   systemPrompt, messagesForLlm, model, echoedModel }. reasoningHistory is handed to a prompt
 *   stack's recent_history render so a text transcript follows the same carry policy as native
 *   messages. sessionTools is a turn-scoped registry: the everyday
 *   default set when toolNames is null/undefined, or exactly the chat's allow-list when it names
 *   one ([] = none). Either way the model can grow it with list_tools/load_tools, bounded by that
 *   allow-list. model is the caller's override first, then the chat's own
 *   params.model, and is undefined when neither names one (runTurn then uses the provider's
 *   default); echoedModel is what the client's response labels as the model and is never
 *   undefined. For a persisted chat with a selected stack, the stack owns date/system/memory/
 *   history order; otherwise household/chat memory is injected and history trimmed as before.
 *   Without a chatId all of that is skipped.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads settings and chat memory from Postgres)
 *     state_ownership: []
 *     external_io:     [Postgres (read-only: orchestrator_settings, workspace_memory,
 *                       chat_memory_entries), the LlmProvider factory for a profile override]
 */

import { createLlmProviderForProfile } from '../io/llm/index.js';
import { createGatedLlmProvider } from '../io/llm/llmGate.js';
import { createConnectionFallbackResolver } from '../io/llm/fallbackProvider.js';
import { log } from '../io/logger.js';
import type { ChatParams } from '../io/chatSessions.js';
import type { LlmConnectionProfile, LlmConnectionStore } from '../io/llmConnections/types.js';
import type { LlmMessage, LlmProvider, ReasoningHistory } from '../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { PostgresClient } from '../io/postgres.js';
import { filterToolRegistry, type ToolRegistry } from '../orchestrator/toolRegistry.js';
import { createTurnToolRegistry } from '../orchestrator/toolDiscovery.js';
import { buildToolCapabilityNote } from '../orchestrator/toolCapabilities.js';
import { formatCurrentDateContext } from '../util/dateContext.js';
import { getWorkspaceTimezone } from './adminServer.js';
import { resolvePreStackContext, resolvePromptStackContext } from './promptAssembly/promptStack.js';

/** The slice of HttpServerDeps a turn needs. HttpServerDeps satisfies this structurally, so the
 *  handlers pass their own deps straight in without a translation layer. */
export interface ChatTurnPreparationDeps {
  llm: LlmProvider;
  db: PostgresClient;
  tools: ToolRegistry;
  settings: OrchestratorSettingsStore;
  /** Every named connection — the set a chat's override may name. */
  llmConnections: LlmConnectionStore;
  modelName: string;
}

export interface ResolvedTurnLlm {
  turnLlm: LlmProvider;
  /** The label echoed back when neither the request nor the chat names a model. */
  turnDefaultModel: string;
  /** The active/overridden connection's vision capability. `turnLlm` may be the live façade, whose
   *  scalar `supportsVision` is the boot row's; this is the value that follows a connection switch,
   *  so an image turn does not keep the old answer until a restart. */
  supportsVision: boolean;
  /** The resolved connection's reasoning-carry policy. Resolved here, like supportsVision, because
   *  the live façade's scalar is the boot row's and a per-chat connection can differ. */
  reasoningHistory: ReasoningHistory;
}

export interface PrepareChatTurnArgs {
  deps: ChatTurnPreparationDeps;
  userId: string;
  /** Present only for a persisted chat — it is what turns on memory injection and trimming. */
  chatId?: string;
  sessionParams: ChatParams;
  /** The chat's tool allow-list (session.toolNames): null/undefined means the everyday default
   *  set (defaultToolSet.ts), [] means none, anything else is a hard allow-list. A stateless turn
   *  has no session and passes undefined, getting the same everyday set as a new chat. */
  toolNames?: string[] | null;
  /** The history as the caller built it (attachments/images already spliced in, if any). */
  messagesForLlm: LlmMessage[];
  turnLlm: LlmProvider;
  turnDefaultModel: string;
  /** The resolved connection's reasoning-carry policy, used only when a prompt stack renders the
   *  history as text. Native message history carries the policy on the provider itself. */
  reasoningHistory: ReasoningHistory;
  /** The request's own model picker, if it sent one (body.model). Undefined for regeneration,
   *  which is not a new request and uses the chat's stored params. */
  modelOverride?: string;
  /** The chat's selected prompt stack, if any. Only a persisted chat can have one; absent means
   *  the pre-stack date + system + memory path runs exactly as before. */
  promptStackId?: string | null;
}

export interface PreparedChatTurn {
  sessionTools: ToolRegistry;
  systemPrompt: string;
  messagesForLlm: LlmMessage[];
  model: string | undefined;
  echoedModel: string;
}

/** A chat's own connection override swaps in a throwaway provider for that one named connection —
 *  cheap, since every provider here is a stateless fetch wrapper. Gated exactly like deps.llm
 *  (index.ts wraps that one once, at boot): a call through an override is as real a call as one
 *  through the workspace's active connection (principles.md §14 doesn't carve out "which
 *  connection"). Unlike the deployment setting, this needs no restart to take effect.
 *
 *  `params.connectionId` is the current shape; `params.profile` is the pre-registry name kept so
 *  existing chats keep working. An unknown reference falls back to the active connection with a
 *  log line, never a failed turn. */
function turnProvider(deps: ChatTurnPreparationDeps, connection: LlmConnectionProfile): LlmProvider {
  return createGatedLlmProvider(createLlmProviderForProfile(connection), deps.db, deps.settings, {
    resolveFallback: createConnectionFallbackResolver(deps.llmConnections, deps.settings),
  });
}

export async function resolveTurnLlm(
  deps: ChatTurnPreparationDeps,
  sessionParams: ChatParams,
  chatId?: string,
): Promise<ResolvedTurnLlm> {
  // A minimal caller (older verification fixture, a host embedding the turn path without the
  // admin registry) can still run on the boot-time provider.
  if (!deps.llmConnections) {
    return {
      turnLlm: deps.llm,
      turnDefaultModel: deps.modelName,
      supportsVision: deps.llm.supportsVision,
      reasoningHistory: 'tool-call-turns',
    };
  }
  const connectionId = sessionParams.connectionId;
  if (connectionId) {
    const connection = await deps.llmConnections.resolveById(connectionId);
    if (!connection) {
      log.error(
        `chat_id ${chatId ?? '(unknown)'} names unknown connection "${connectionId}" — falling back to the active connection`,
      );
      return activeTurnLlm(deps);
    }
    return {
      turnLlm: turnProvider(deps, connection),
      turnDefaultModel: connection.model,
      supportsVision: connection.supportsVision,
      reasoningHistory: connection.reasoningHistory ?? 'tool-call-turns',
    };
  }

  if (sessionParams.profile) {
    const connection = await deps.llmConnections.resolveByName(sessionParams.profile);
    if (connection) {
      return {
        turnLlm: turnProvider(deps, connection),
        turnDefaultModel: connection.model,
        supportsVision: connection.supportsVision,
        reasoningHistory: connection.reasoningHistory ?? 'tool-call-turns',
      };
    }
    log.error(
      `chat_id ${chatId ?? '(unknown)'} names unknown profile "${sessionParams.profile}" (no such named connection) — falling back to the active connection`,
    );
  }

  // Resolve the active row live rather than returning the boot-time singleton: changing the
  // household default, or its model, applies on the next turn without a restart.
  return activeTurnLlm(deps);
}

async function activeTurnLlm(deps: ChatTurnPreparationDeps): Promise<ResolvedTurnLlm> {
  // deps.llm is the live façade in the real composition root (io/llm/liveProvider.ts): every call
  // resolves the active row and decrypts its current key, so a switched connection or a rotated
  // credential applies without a restart. The façade's scalar supportsVision is the boot row's,
  // though, so resolve the active row here for the one value the image path needs synchronously.
  if (!deps.llmConnections) {
    return {
      turnLlm: deps.llm,
      turnDefaultModel: deps.modelName,
      supportsVision: deps.llm.supportsVision,
      reasoningHistory: 'tool-call-turns',
    };
  }
  const active = await deps.llmConnections.resolveActive();
  if (!active) {
    return {
      turnLlm: deps.llm,
      turnDefaultModel: deps.modelName,
      supportsVision: deps.llm.supportsVision,
      reasoningHistory: 'tool-call-turns',
    };
  }
  return {
    turnLlm: deps.llm,
    turnDefaultModel: deps.modelName,
    supportsVision: active.supportsVision,
    reasoningHistory: active.reasoningHistory ?? 'tool-call-turns',
  };
}

export async function prepareChatTurn({
  deps,
  userId,
  chatId,
  sessionParams,
  toolNames,
  messagesForLlm,
  turnLlm,
  turnDefaultModel,
  reasoningHistory,
  modelOverride,
  promptStackId,
}: PrepareChatTurnArgs): Promise<PreparedChatTurn> {
  // null/undefined means "the server's everyday set", not "every registered tool": the turn
  // wrapper starts from defaultToolSet.ts and lets the model grow it with list_tools/load_tools.
  // An explicit array (including []) is a hard allow-list and also counts as already loaded.
  const allowedTools = toolNames == null ? deps.tools : filterToolRegistry(deps.tools, toolNames);
  const sessionTools = createTurnToolRegistry(allowedTools, toolNames ?? undefined);

  // Unconditional, on every turn — a model has no reliable sense of "today" on its own, and
  // date-taking tools (add_meal_plan_entry, get_meal_plan, ...) need it regardless of whether
  // this chat has its own custom system prompt, or even a chat_id at all (Open WebUI's stateless
  // traffic gets it too). workspace_timezone is read live, not cached at boot, so changing it in
  // Settings takes effect on the very next turn, no restart.
  const timezone = await getWorkspaceTimezone(deps.settings);
  let systemPrompt = [formatCurrentDateContext(timezone), sessionParams.system].filter(Boolean).join('\n\n');
  let history = messagesForLlm;
  let usedPromptStack = false;

  // A persisted chat with a selected stack owns the whole context construction: date, system,
  // memory, and history are slots, in the order the user saved. An unresolved stack id (deleted
  // between reads, or invisible) falls through to the pre-stack path rather than failing a turn.
  if (chatId && promptStackId) {
    const resolved = await resolvePromptStackContext({
      db: deps.db,
      settings: deps.settings,
      userId,
      chatId,
      stackId: promptStackId,
      sessionParams,
      messagesForLlm,
      timezone,
      reasoningHistory,
    });
    if (resolved) {
      systemPrompt = resolved.systemPrompt;
      history = resolved.messagesForLlm;
      usedPromptStack = true;
    } else {
      log.warn(`chat ${chatId} names a prompt stack that no longer exists — falling back to the pre-stack prompt`, {
        promptStackId,
      });
    }
  }

  // docs/chat-memory.md: only the persisted-session path (Dibbler's own frontend, which the
  // rolling-sync pipeline actually maintains derived state for) gets server-side history trimming
  // and memory injection — a stateless caller (Open WebUI) gets exactly what it sent, unchanged.
  // The stack path already resolved both from the same helpers, so this is only the fallback.
  if (chatId && !usedPromptStack) {
    const fallback = await resolvePreStackContext({
      db: deps.db,
      settings: deps.settings,
      userId,
      chatId,
      sessionParams,
      messagesForLlm: history,
      timezone,
    });
    systemPrompt = fallback.systemPrompt;
    history = fallback.messagesForLlm;
  }

  // The capability map runs last, after whichever prompt path won, so a prompt stack can't hide
  // the fact that more domains exist. It is generated from this turn's actual catalog: a domain
  // whose plugin registered nothing is never advertised.
  const capabilityNote = buildToolCapabilityNote(sessionTools.catalog());
  if (capabilityNote) systemPrompt = [systemPrompt, capabilityNote].filter(Boolean).join('\n\n');

  // A client's own model picker (Open WebUI's dropdown) sends its selection in the request — that
  // is what actually takes effect. The chat's own params.model is the next choice, and
  // turnDefaultModel only remains as the label echoed back when neither named one.
  const model = modelOverride ?? sessionParams.model;

  log.debug('chat turn prepared', {
    userId,
    chatId,
    provider: turnLlm.name,
    model: model ?? '(provider default)',
    historyLength: history.length,
  });

  return {
    sessionTools,
    systemPrompt,
    messagesForLlm: history,
    model,
    echoedModel: model ?? turnDefaultModel,
  };
}
