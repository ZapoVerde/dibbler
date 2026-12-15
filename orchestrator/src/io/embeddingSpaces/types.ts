/**
 * @file orchestrator/src/io/embeddingSpaces/types.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — shared types only, no behavior
 * @description
 * The contract between the space store, the transfer runner, the plugin-facing embedding runtime
 * and the admin routes. Each is a different band of the same feature, and they all need the same
 * small vocabulary: a space row, a transfer row, and the one batch shape a write produces for a
 * given space. Keeping them here stops the admin route from importing the runner's implementation
 * just to describe a response.
 *
 * @api-declaration
 * EmbeddingSpaceRow / EmbeddingTransferRow — the database rows
 * EmbeddingSpaceSummary / EmbeddingTransferSummary — the live shapes the Connections tab reads
 * EmbeddedBatch — vectors for one space, ready to write
 * EmbeddingRuntime — what tool handlers use (query embedding, write embedding, vector write)
 * EmbeddingSpaceService — the runtime plus the admin/store surface
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { EmbeddingProvider } from '../embeddings/types.js';

export type EmbeddingSpaceStatus = 'active' | 'inactive';
export type EmbeddingTransferStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type EmbeddingSubjectKind = 'document' | 'document_chunk' | 'chat_chunk' | 'note';

export interface EmbeddingSpaceRow {
  space_id: string;
  name: string;
  provider: string;
  model: string;
  dimension: number;
  status: EmbeddingSpaceStatus;
  created_at: string;
  activated_at: string | null;
}

export interface EmbeddingTransferRow {
  transfer_id: string;
  target_space_id: string;
  previous_space_id: string | null;
  status: EmbeddingTransferStatus;
  total_rows: number;
  embedded_rows: number;
  estimated_tokens: string | number;
  processed_tokens: string | number;
  last_error: string | null;
  created_at: string;
  started_at: string | null;
  updated_at: string;
  completed_at: string | null;
}

export interface EmbeddingCoverage {
  /** Rows this space can answer for: the searchable chunk kinds. Document-level vectors are legacy
   *  and notes are deliberately out of scope (0127's preamble). */
  totalRows: number;
  embeddedRows: number;
  missingRows: number;
  /** ceil(characters / 4) over the missing rows — an estimate, because embedding spend is unmetered. */
  estimatedTokens: number;
}

export interface EmbeddingTransferSummary {
  transferId: string;
  targetSpaceId: string;
  targetSpaceName: string;
  previousSpaceId: string | null;
  status: EmbeddingTransferStatus;
  totalRows: number;
  embeddedRows: number;
  /** Recomputed live, not derived from total/embedded: rows can arrive while a transfer runs. */
  missingRows: number;
  estimatedTokens: number;
  processedTokens: number;
  lastError: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  completedAt: string | null;
}

export interface EmbeddingSpaceSummary extends EmbeddingSpaceRow {
  isActive: boolean;
  coverage: EmbeddingCoverage;
  openTransfer: EmbeddingTransferSummary | null;
}

export interface EmbeddedBatch {
  spaceId: string;
  vectors: number[][];
}

/** The narrow database surface a write helper needs. DbSession satisfies it structurally, so a
 *  plugin can pass the session it already has without this module importing postgres.ts. */
export interface EmbeddingWriteSession {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface EmbeddingRuntime {
  /** The active space, or null when none is configured. Reads fresh on every call: activation is a
   *  pointer change and no consumer may cache it across a flip. */
  activeSpace(): Promise<EmbeddingSpaceRow | null>;
  /** A query vector and the space it belongs to. Search must use both together — mixing a vector
   *  from one space with a distance over another errors, which is the point. */
  embedQuery(text: string): Promise<{ spaceId: string; vector: number[] }>;
  /** Document vectors for every space a new row must be written to: the active space plus any open
   *  transfer target. Dual-write is what makes the flip race-free. */
  embedDocuments(texts: string[]): Promise<EmbeddedBatch[]>;
  /** Upsert one subject's vectors inside the caller's existing user-scoped session. */
  writeVectors(
    session: EmbeddingWriteSession,
    userId: string,
    subjectKind: EmbeddingSubjectKind,
    subjectId: string,
    batches: readonly EmbeddedBatch[],
  ): Promise<void>;
}

export interface CreateEmbeddingSpaceInput {
  name: string;
  provider: string;
  model: string;
  dimension: number;
}

export interface EmbeddingSpaceService extends EmbeddingRuntime {
  listSpaces(): Promise<EmbeddingSpaceSummary[]>;
  getSpace(spaceId: string): Promise<EmbeddingSpaceRow | null>;
  createSpace(input: CreateEmbeddingSpaceInput): Promise<EmbeddingSpaceRow>;
  deleteSpace(spaceId: string): Promise<'deleted' | 'not_found' | 'is_active' | 'has_open_transfer'>;
  /** Plans a transfer (status pending) and returns its estimate. The pointer does NOT move. */
  activateSpace(spaceId: string): Promise<EmbeddingTransferSummary>;
  listTransfers(): Promise<EmbeddingTransferSummary[]>;
  startTransfer(transferId: string): Promise<EmbeddingTransferSummary>;
  pauseTransfer(transferId: string): Promise<EmbeddingTransferSummary>;
  /** Abandon a plan or a stopped transfer. Completed rows stay (they are real vectors); the target
   *  simply stops being a write destination and the active pointer never moved. */
  cancelTransfer(transferId: string): Promise<EmbeddingTransferSummary>;
  /** The runner's own view: a running transfer, the provider for its target, and batch work. */
  openTransfer(): Promise<EmbeddingTransferRow | null>;
  markTransferRunning(transferId: string): Promise<void>;
  markTransferPaused(transferId: string): Promise<void>;
  markTransferFailed(transferId: string, error: string): Promise<void>;
  completeTransfer(transferId: string): Promise<void>;
  nextMissingBatch(
    spaceId: string,
    batchSize: number,
  ): Promise<{ userId: string; rows: { kind: EmbeddingSubjectKind; subjectId: string; text: string }[] } | null>;
  recordBatch(transferId: string, rowCount: number, tokens: number): Promise<void>;
  coverageFor(spaceId: string): Promise<EmbeddingCoverage>;
  estimateFor(spaceId: string): Promise<{ missingRows: number; estimatedTokens: number }>;
  providerForSpace(space: EmbeddingSpaceRow): Promise<EmbeddingProvider>;
}
