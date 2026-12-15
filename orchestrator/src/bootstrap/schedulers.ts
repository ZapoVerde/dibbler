/**
 * @file orchestrator/src/bootstrap/schedulers.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — starts every background loop in its boot order
 * @description
 * The seventh startup phase. These loops all need the full tool registry, the gated LLM, or the
 * real chat store, none of which is reachable from inside pluginLoader's plugin-scoped deps, so
 * they live at the same composition-root tier as the HTTP server. The order of the calls and of
 * the log lines is behaviour: it is the order an operator has always seen in `docker logs`, and
 * moving a loop would move its first tick relative to the turn boot sweep and the listener.
 *
 * The loops read the current runtime generation per tick rather than capturing one: agent-routine
 * dispatch asks for tools on each wake, and event projection asks for sources on each pass. A plugin
 * enable/disable therefore reaches a running loop without restarting it.
 *
 * The SEQTA notice loop is the one conditional start: a missing or too-small interval disables it
 * with an explanatory line rather than hammering a live school service. That branch and both its
 * log messages are kept exactly where they were.
 *
 * @api-declaration
 * startSchedulers(persistence, models, tooling, chat) — starts agent-routine dispatch, chat memory
 * sync, three retention sweeps, event projection, SEQTA notices/mirror and school calendar sync.
 * Returns nothing; each starter owns its own timer and error handling.
 *
 * @contract
 *   assertions:
 *     purity:          impure (starts timers, reads env, logs)
 *     state_ownership: []
 *     external_io:     [Postgres via the loops, logger]
 */

import { log } from '../io/logger.js';
import { startAgentRoutineDispatchLoop } from '../orchestrator/agentRoutineDispatch.js';
import { startChatMemorySyncLoop } from '../orchestrator/chatMemorySync.js';
import { startChatThumbnailRetentionLoop } from '../orchestrator/chatThumbnailRetention.js';
import { startChatImageRetentionLoop } from '../orchestrator/chatImageRetention.js';
import { startChatThemeLoop } from '../orchestrator/chatThemeLoop.js';
import { createChatThemePipeline } from '../io/chatThemes/pipeline.js';
import { startEventProjectionLoop } from '../orchestrator/eventProjectionLoop.js';
import { startEmbeddingTransferLoop } from '../io/embeddingSpaces/index.js';
import type { PersistenceContext } from './persistence.js';
import type { ModelRuntime } from './modelRuntime.js';
import type { Tooling } from './tooling.js';
import type { ChatRuntime } from './chatRuntime.js';

export function startSchedulers(
  persistence: PersistenceContext,
  models: ModelRuntime,
  tooling: Tooling,
  chat: ChatRuntime,
): void {
  const { db, settings, credentials } = persistence;

  // Not a plugin background job (orchestrator/src/orchestrator/agentRoutineDispatch.ts's own doc
  // explains why: it needs the full tool registry and runTurn, neither reachable from inside
  // pluginLoader.ts's plugin-scoped deps) — started directly here, the same composition-root tier
  // startHttpServer is, once every piece it needs (the gated llm above, tools, chats) exists.
  // The tools getter is read per dispatch, so a routine that wakes after an enable/disable uses the
  // current generation. A routine already running keeps the registry it captured.
  const dispatchDeps = { db, llm: models.llm, tools: tooling.runtime.current().tools, chats: chat.chats, settings };
  Object.defineProperty(dispatchDeps, 'tools', {
    get: () => tooling.runtime.current().tools,
    enumerable: true,
  });
  startAgentRoutineDispatchLoop(dispatchDeps);

  // Rolling chat summarization/RAG (docs/chat-memory.md) — same composition-root tier as the
  // dispatch loop above and for the same reason (needs io/llm/callContext.ts's runWithCallContext,
  // not reachable from a plugin). llmConnections lets it build its own throwaway connection when
  // chat_memory_connection_id names one, the same per-call construction the chat turn uses.
  startChatMemorySyncLoop({ db, llm: models.llm, embeddings: models.embeddings, settings, llmConnections: models.llmConnections });

  // Living backdrop (db/migrations/0130): one cheap decision call per new assistant message on an
  // opted-in chat, then describe + paint only when the theme is new. A scheduler rather than turn
  // middleware so a slow Runware call never delays a reply and every turn path is covered.
  const themePipeline = createChatThemePipeline({
    db,
    llm: models.llm,
    imageConnections: models.imageConnections,
    imageStore: models.chatThemeStore,
    credentials,
    llmConnections: models.llmConnections,
    settings,
  });
  startChatThemeLoop({ pipeline: themePipeline, store: themePipeline.store });

  // Resumable embedding-space transfers (db/migrations/0127). Starting it unconditionally means a
  // deploy resumes a backfill that was running, and a `pending` plan waits for the explicit Start in
  // Connections rather than spending money on its own.
  startEmbeddingTransferLoop({ db, spaces: models.embeddingSpaces });

  // The 30-day TTL on persisted chat thumbnails (db/migrations/0046) — see
  // orchestrator/chatThumbnailRetention.ts. Nothing user-visible depends on the sweep running on a
  // particular cadence, so it lives at the same composition-root tier as the loops above rather
  // than being a plugin job.
  startChatThumbnailRetentionLoop(chat.chats);
  // The same 30-day window for full-resolution chat attachments, plus their files
  // (db/migrations/0082_chat_message_images.sql, orchestrator/chatImageRetention.ts).
  startChatImageRetentionLoop({ db, rootDir: models.chatImageDir });

  // The IRC download retention sweep (the Books package) is that package's background job now: it
  // prunes a table the package owns, so a disabled Books needs no sweep.

  // Events + entities (db/migrations/0084_events_entities.sql): refresh the deterministic
  // projection every 5 minutes. The same projector is also reachable on demand through
  // POST /v1/events/project. It reads source tables only; writes stay in the new derived tables.
  // The composed source list: core's, then every enabled package's (the School package contributes
  // the staff-email aliases). A disabled package's source is absent, so the tick simply skips it.
  startEventProjectionLoop({ db, sources: () => tooling.runtime.current().projectionSources });
  log.info('event projection every 5 minute(s)');

  // The SEQTA notice loop, mirror sync and public school calendar sync all live in
  // the School package now: they are that package's background jobs, started by its
  // startBackgroundJobs and stopped when it is disabled.

}
