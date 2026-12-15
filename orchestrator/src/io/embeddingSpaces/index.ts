/**
 * @file orchestrator/src/io/embeddingSpaces/index.ts
 * @stamp 2026-11-13
 * @architectural-role Orchestrator — the embedding-space feature's one import boundary
 * @description
 * Composition root of the space feature: the service every consumer holds, the boot-time
 * reconciliation of the migration's seeded space with the deployment's env, and the transfer worker.
 * Nothing outside this directory should need to know that `embedding_spaces`, `embeddings` and
 * `embedding_transfers` are three tables rather than one runtime object.
 *
 * @api-declaration
 * createEmbeddingSpaceService — see ./service.ts
 * startEmbeddingTransferLoop — see ./transferLoop.ts
 * reconcileLegacySpaceFromEnv — see ./store.ts
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export { createEmbeddingSpaceService, estimateTokens } from './service.js';
export { startEmbeddingTransferLoop } from './transferLoop.js';
export { reconcileLegacySpaceFromEnv } from './store.js';
export type {
  CreateEmbeddingSpaceInput,
  EmbeddedBatch,
  EmbeddingCoverage,
  EmbeddingRuntime,
  EmbeddingSpaceRow,
  EmbeddingSpaceService,
  EmbeddingSpaceSummary,
  EmbeddingSubjectKind,
  EmbeddingTransferRow,
  EmbeddingTransferStatus,
  EmbeddingTransferSummary,
  EmbeddingWriteSession,
} from './types.js';
