/**
 * @file orchestrator/src/io/embeddingSpaces/service.ts
 * @stamp 2026-11-13
 * @architectural-role Orchestrator — the one embedding-space object every consumer holds
 * @description
 * This is the seam that replaced the single env-selected provider. It answers two questions that a
 * bare EmbeddingProvider cannot: which space Search is reading, and which spaces a new vector must
 * be written to while a transfer is open. Both answers are read from the database on every call —
 * activation is a pointer change, so caching the active space across it would keep the old ranking
 * until a restart, which is exactly what this feature removes.
 *
 * **Search.** `embedQuery` returns the space id with the vector. The search tools put both in the
 * same query (`e.space_id = $space and order by e.vector <-> $query`), so there is no way to rank
 * one space's vectors with another space's query. pgvector makes that a hard error rather than a
 * silent quality bug, and the verification asserts the predicate is present.
 *
 * **Write.** `embedDocuments` returns one batch per space a row belongs in: the active space, plus
 * any open transfer target. That dual-write is what closes the flip race — a row inserted while the
 * transfer is finishing is already in the target, and a row inserted after the flip is written to
 * the new active space. The transfer's NOT EXISTS sweep is still the backfill for anything older.
 *
 * A target whose key is missing does not fail the workspace's save: the active batch is written and
 * the target is skipped, and the transfer is the thing that surfaces the configuration error. If the
 * *active* space cannot embed, the caller gets the same failure it had before this feature, so the
 * degrade rule (io/embeddings/degrade.ts) still applies unchanged.
 *
 * @api-declaration
 * createEmbeddingSpaceService({ db, credentials }) — the runtime + admin store described by
 *   EmbeddingSpaceService
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres, credential decrypt, provider network calls)
 *     state_ownership: [the provider cache in providers.ts belongs to this instance]
 *     external_io:     [Postgres, provider embeddings APIs]
 */

import { EmbeddingsUnavailableError } from '../embeddings/index.js';
import type { PostgresClient } from '../postgres.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import { toPgVectorLiteral } from '../../util/pgvector.js';
import {
  coverageFor as coverageForSpace,
  listUserIds,
  missingBatchForUser,
} from './coverage.js';
import { createSpaceProviderFactory } from './providers.js';
import {
  deleteSpaceRow,
  flipTransfer,
  getActiveSpaceRow,
  getSpaceRow,
  getTransferRow,
  insertSpaceRow,
  insertTransferRow,
  listSpaceRows,
  listTransferRows,
  openTransferRow,
  recordTransferBatch,
  setTransferStatus,
} from './store.js';
import { EMBEDDING_PROVIDERS } from '../embeddings/index.js';
import type {
  CreateEmbeddingSpaceInput,
  EmbeddedBatch,
  EmbeddingSpaceRow,
  EmbeddingSpaceService,
  EmbeddingSpaceSummary,
  EmbeddingSubjectKind,
  EmbeddingTransferRow,
  EmbeddingTransferSummary,
  EmbeddingWriteSession,
} from './types.js';

const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9 ._:/-]{0,63}$/;

function estimateTokens(texts: readonly string[]): number {
  return texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);
}

export function createEmbeddingSpaceService(deps: {
  db: PostgresClient;
  credentials: ProviderCredentialStore;
  /** Defaults to process.env; an explicit value keeps verifications hermetic. */
  env?: NodeJS.ProcessEnv;
}): EmbeddingSpaceService {
  const providers = createSpaceProviderFactory(deps.credentials, deps.env ?? process.env);

  async function writeSpaceRows(): Promise<EmbeddingSpaceRow[]> {
    const [active, open] = await Promise.all([getActiveSpaceRow(deps.db), openTransferRow(deps.db)]);
    const rows = active ? [active] : [];
    if (open && open.target_space_id !== active?.space_id) {
      const target = await getSpaceRow(deps.db, open.target_space_id);
      if (target) rows.push(target);
    }
    return rows;
  }

  async function summaryForTransfer(
    row: EmbeddingTransferRow,
    options: { live?: boolean } = {},
  ): Promise<EmbeddingTransferSummary> {
    const target = await getSpaceRow(deps.db, row.target_space_id);
    const coverage =
      options.live === false ? null : await coverageForSpace(deps.db, row.target_space_id);
    return {
      transferId: row.transfer_id,
      targetSpaceId: row.target_space_id,
      targetSpaceName: target?.name ?? '(deleted space)',
      previousSpaceId: row.previous_space_id,
      status: row.status,
      totalRows: row.total_rows,
      embeddedRows: row.embedded_rows,
      missingRows: coverage?.missingRows ?? 0,
      estimatedTokens: Number(row.estimated_tokens),
      processedTokens: Number(row.processed_tokens),
      lastError: row.last_error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
    };
  }

  const service: EmbeddingSpaceService = {
    async activeSpace() {
      return getActiveSpaceRow(deps.db);
    },

    async embedQuery(text: string) {
      const active = await getActiveSpaceRow(deps.db);
      if (!active) {
        throw new EmbeddingsUnavailableError(
          'no embedding space is active — create one in Settings → Connections → Embeddings',
        );
      }
      const provider = await providers.providerFor(active);
      return { spaceId: active.space_id, vector: await provider.embedQuery(text) };
    },

    async embedDocuments(texts: string[]) {
      if (texts.length === 0) return [];
      const spaces = await writeSpaceRows();
      if (spaces.length === 0) {
        throw new EmbeddingsUnavailableError(
          'no embedding space is active — create one in Settings → Connections → Embeddings',
        );
      }

      const active = spaces.find((space) => space.status === 'active');
      const failures: { space: EmbeddingSpaceRow; error: unknown }[] = [];
      const batches: EmbeddedBatch[] = [];

      // Sequential rather than Promise.all: a transfer is already an extra paid call per write, and
      // parallel provider calls make a rate-limit message much harder to attribute to a space.
      for (const space of spaces) {
        try {
          const provider = await providers.providerFor(space);
          batches.push({ spaceId: space.space_id, vectors: await provider.embedDocuments(texts) });
        } catch (error) {
          failures.push({ space, error });
        }
      }

      const activeFailure = active && failures.find((failure) => failure.space.space_id === active.space_id);
      if (activeFailure) throw activeFailure.error;
      if (batches.length === 0 && failures[0]) throw failures[0].error;
      // A target failure is not a save failure: the row is written to the active space, and the next
      // transfer pass picks it up. The runner reports the target's own error when it needs to.
      return batches;
    },

    async writeVectors(
      session: EmbeddingWriteSession,
      userId: string,
      subjectKind: EmbeddingSubjectKind,
      subjectId: string,
      batches: readonly EmbeddedBatch[],
    ) {
      for (const batch of batches) {
        if (batch.vectors.length === 0) continue;
        const values: string[] = [];
        const params: unknown[] = [subjectKind, subjectId, userId, batch.spaceId];
        for (const vector of batch.vectors) {
          params.push(toPgVectorLiteral(vector));
          values.push(`($1, $2, $4, $3, $${params.length})`);
        }
        await session.query(
          `insert into embeddings (subject_kind, subject_id, space_id, user_id, vector)
           values ${values.join(', ')}
           on conflict (subject_kind, subject_id, space_id) do update set
             vector = excluded.vector,
             user_id = excluded.user_id,
             created_at = now()`,
          params,
        );
      }
    },

    async listSpaces() {
      const [spaces, open] = await Promise.all([listSpaceRows(deps.db), openTransferRow(deps.db)]);
      const openSummary = open ? await summaryForTransfer(open) : null;
      const summaries: EmbeddingSpaceSummary[] = [];
      for (const space of spaces) {
        summaries.push({
          ...space,
          isActive: space.status === 'active',
          coverage: await coverageForSpace(deps.db, space.space_id),
          openTransfer: openSummary?.targetSpaceId === space.space_id ? openSummary : null,
        });
      }
      return summaries;
    },

    getSpace: (spaceId) => getSpaceRow(deps.db, spaceId),

    async createSpace(input: CreateEmbeddingSpaceInput) {
      const name = input.name.trim();
      if (!NAME_PATTERN.test(name)) {
        throw new Error('a space name is 1–64 letters, digits, spaces or . _ : / -');
      }
      if (!(EMBEDDING_PROVIDERS as readonly string[]).includes(input.provider)) {
        throw new Error(`provider must be one of: ${EMBEDDING_PROVIDERS.join(', ')}`);
      }
      if (!input.model.trim()) throw new Error('a model is required');
      if (!Number.isInteger(input.dimension) || input.dimension <= 0) {
        throw new Error('dimension must be a positive integer');
      }
      return insertSpaceRow(deps.db, {
        name,
        provider: input.provider,
        model: input.model.trim(),
        dimension: input.dimension,
      });
    },

    async deleteSpace(spaceId: string) {
      const space = await getSpaceRow(deps.db, spaceId);
      if (!space) return 'not_found';
      if (space.status === 'active') return 'is_active';
      const open = await openTransferRow(deps.db);
      if (open?.target_space_id === spaceId) return 'has_open_transfer';
      return (await deleteSpaceRow(deps.db, spaceId)) ? 'deleted' : 'not_found';
    },

    async activateSpace(spaceId: string) {
      const [target, active, open] = await Promise.all([
        getSpaceRow(deps.db, spaceId),
        getActiveSpaceRow(deps.db),
        openTransferRow(deps.db),
      ]);
      if (!target) throw new Error('space not found');
      if (target.status === 'active') throw new Error('that space is already active');
      if (open) {
        if (open.target_space_id === spaceId) return summaryForTransfer(open);
        throw new Error('another transfer is already open — finish or pause it before planning another');
      }

      const coverage = await coverageForSpace(deps.db, spaceId);
      const row = await insertTransferRow(deps.db, {
        targetSpaceId: spaceId,
        previousSpaceId: active?.space_id ?? null,
        totalRows: coverage.missingRows,
        estimatedTokens: coverage.estimatedTokens,
      });
      return summaryForTransfer(row);
    },

    async listTransfers() {
      const rows = await listTransferRows(deps.db);
      const summaries: EmbeddingTransferSummary[] = [];
      for (const row of rows) {
        // A completed transfer's missing count can only grow after that space stops being active;
        // it is not the number a reader needs, and recomputing every user's rows for old history is
        // not worth the query. Open transfers are the ones whose progress is live.
        summaries.push(await summaryForTransfer(row, { live: row.status !== 'completed' }));
      }
      return summaries;
    },

    async startTransfer(transferId: string) {
      const row = await getTransferRow(deps.db, transferId);
      if (!row) throw new Error('transfer not found');
      if (row.status === 'completed') throw new Error('that transfer is already complete');
      if (row.status !== 'running') {
        await setTransferStatus(deps.db, transferId, 'running');
      }
      return summaryForTransfer((await getTransferRow(deps.db, transferId))!);
    },

    async pauseTransfer(transferId: string) {
      const row = await getTransferRow(deps.db, transferId);
      if (!row) throw new Error('transfer not found');
      if (row.status === 'completed') throw new Error('that transfer is already complete');
      if (row.status === 'paused') return summaryForTransfer(row);
      await setTransferStatus(deps.db, transferId, 'paused');
      return summaryForTransfer((await getTransferRow(deps.db, transferId))!);
    },

    async cancelTransfer(transferId: string) {
      const row = await getTransferRow(deps.db, transferId);
      if (!row) throw new Error('transfer not found');
      if (row.status === 'completed') throw new Error('that transfer is already complete');
      if (row.status === 'cancelled') return summaryForTransfer(row);
      await setTransferStatus(deps.db, transferId, 'cancelled');
      return summaryForTransfer((await getTransferRow(deps.db, transferId))!);
    },

    openTransfer: () => openTransferRow(deps.db),
    markTransferRunning: (transferId) => setTransferStatus(deps.db, transferId, 'running'),
    markTransferPaused: (transferId) => setTransferStatus(deps.db, transferId, 'paused'),
    markTransferFailed: (transferId, error) => setTransferStatus(deps.db, transferId, 'failed', error),
    completeTransfer: async (transferId) => {
      const row = await getTransferRow(deps.db, transferId);
      if (!row) throw new Error('transfer not found');
      await flipTransfer(deps.db, transferId, row.target_space_id);
    },

    async nextMissingBatch(spaceId: string, batchSize: number) {
      const userIds = await listUserIds(deps.db);
      for (const userId of userIds) {
        const rows = await missingBatchForUser(deps.db, userId, spaceId, batchSize);
        if (rows.length > 0) return { userId, rows };
      }
      return null;
    },

    recordBatch: (transferId, rowCount, tokens) => recordTransferBatch(deps.db, transferId, rowCount, tokens),

    coverageFor: (spaceId) => coverageForSpace(deps.db, spaceId),

    async estimateFor(spaceId) {
      const coverage = await coverageForSpace(deps.db, spaceId);
      return { missingRows: coverage.missingRows, estimatedTokens: coverage.estimatedTokens };
    },

    providerForSpace: (space) => providers.providerFor(space),
  };

  return service;
}

/** Exported for the runner's per-batch token count, so the estimate shown before a transfer and the
 *  total recorded during it are the same arithmetic. */
export { estimateTokens };
