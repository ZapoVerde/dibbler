/**
 * @file orchestrator/src/orchestrator/chatMemorySync/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public dependency shape of the chat memory sync
 * @description
 * Type-only module: the contract between the sync runner, its timer owner and the callers that
 * assemble them (bootstrap/schedulers.ts, server/chatRoutes.ts). Holding it here lets run.ts and
 * loop.ts depend on one description of the dependencies instead of on each other, which is what
 * keeps the timer module out of the runner's import graph.
 *
 * The row shapes the SQL queries return, and the resolved-settings bundle those queries are driven
 * by, are implementation detail of ./run.ts and deliberately stay there: they are not part of the
 * surface any caller assembles.
 *
 * @api-declaration
 * ChatMemorySyncDeps — everything one sync pass or one archive extraction may touch: the scoped
 *   Postgres client, the default LLM provider, the embeddings provider, the settings store and the
 *   LLM-connection store
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { EmbeddingRuntime } from '../../io/embeddingSpaces/types.js';
import type { LlmProvider } from '../../io/llm/types.js';
import type { LlmConnectionStore } from '../../io/llmConnections/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';

export interface ChatMemorySyncDeps {
  db: PostgresClient;
  llm: LlmProvider;
  embeddings: EmbeddingRuntime;
  settings: OrchestratorSettingsStore;
  llmConnections: LlmConnectionStore;
}
