/**
 * @file orchestrator/src/io/embeddingSpaces/store.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the space and transfer rows, and the pointer flip
 * @description
 * All SQL for `embedding_spaces` and `embedding_transfers` lives here so the activation route, the
 * transfer runner and the Connections list agree on what a status means. Neither table is
 * RLS-scoped: a space is deployment configuration (which provider the deployment searches with),
 * not one member's data, and transfer counters have the same character.
 *
 * `flip` is one transaction on purpose. Making the old space inactive, the target active and the
 * transfer completed as three statements elsewhere would leave windows where two spaces or none are
 * active, and a partial unique index refuses that state outright rather than letting a reader see it.
 *
 * @api-declaration
 * listSpaceRows / getSpaceRow / getActiveSpaceRow — reads
 * insertSpaceRow / deleteSpaceRow — the editable half
 * getTransferRow / listTransferRows / openTransferRow — transfer reads
 * insertTransferRow / setTransferStatus / recordTransferBatch / flipTransfer — transfer writes
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import type {
  CreateEmbeddingSpaceInput,
  EmbeddingSpaceRow,
  EmbeddingTransferRow,
  EmbeddingTransferStatus,
} from './types.js';

interface SpaceDbRow {
  space_id: string;
  name: string;
  provider: string;
  model: string;
  dimension: number;
  status: 'active' | 'inactive';
  created_at: string;
  activated_at: string | null;
}

interface TransferDbRow {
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

export async function listSpaceRows(db: PostgresClient): Promise<EmbeddingSpaceRow[]> {
  return db.withSystemScope((session) =>
    session.query<SpaceDbRow>('select * from embedding_spaces order by created_at, name'),
  );
}

export async function getSpaceRow(db: PostgresClient, spaceId: string): Promise<EmbeddingSpaceRow | null> {
  const rows = await db.withSystemScope((session) =>
    session.query<SpaceDbRow>('select * from embedding_spaces where space_id = $1', [spaceId]),
  );
  return rows[0] ?? null;
}

export async function getActiveSpaceRow(db: PostgresClient): Promise<EmbeddingSpaceRow | null> {
  const rows = await db.withSystemScope((session) =>
    session.query<SpaceDbRow>("select * from embedding_spaces where status = 'active'"),
  );
  return rows[0] ?? null;
}

export async function insertSpaceRow(
  db: PostgresClient,
  input: CreateEmbeddingSpaceInput,
): Promise<EmbeddingSpaceRow> {
  const rows = await db.withSystemScope((session) =>
    session.query<SpaceDbRow>(
      `insert into embedding_spaces (name, provider, model, dimension)
       values ($1, $2, $3, $4)
       returning *`,
      [input.name, input.provider, input.model, input.dimension],
    ),
  );
  return rows[0]!;
}

export async function deleteSpaceRow(db: PostgresClient, spaceId: string): Promise<boolean> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ space_id: string }>('delete from embedding_spaces where space_id = $1 returning space_id', [spaceId]),
  );
  return rows.length > 0;
}

function mapTransfer(row: TransferDbRow): EmbeddingTransferRow {
  return { ...row };
}

export async function getTransferRow(db: PostgresClient, transferId: string): Promise<EmbeddingTransferRow | null> {
  const rows = await db.withSystemScope((session) =>
    session.query<TransferDbRow>('select * from embedding_transfers where transfer_id = $1', [transferId]),
  );
  return rows[0] ? mapTransfer(rows[0]) : null;
}

export async function listTransferRows(db: PostgresClient): Promise<EmbeddingTransferRow[]> {
  const rows = await db.withSystemScope((session) =>
    session.query<TransferDbRow>('select * from embedding_transfers order by created_at desc'),
  );
  return rows.map(mapTransfer);
}

export async function openTransferRow(db: PostgresClient): Promise<EmbeddingTransferRow | null> {
  const rows = await db.withSystemScope((session) =>
    session.query<TransferDbRow>(
      `select * from embedding_transfers
        where status in ('pending', 'running', 'paused', 'failed')
        order by created_at desc
        limit 1`,
    ),
  );
  return rows[0] ? mapTransfer(rows[0]) : null;
}

export async function insertTransferRow(
  db: PostgresClient,
  input: { targetSpaceId: string; previousSpaceId: string | null; totalRows: number; estimatedTokens: number },
): Promise<EmbeddingTransferRow> {
  const rows = await db.withSystemScope((session) =>
    session.query<TransferDbRow>(
      `insert into embedding_transfers
         (target_space_id, previous_space_id, status, total_rows, estimated_tokens)
       values ($1, $2, 'pending', $3, $4)
       returning *`,
      [input.targetSpaceId, input.previousSpaceId, input.totalRows, input.estimatedTokens],
    ),
  );
  return mapTransfer(rows[0]!);
}

export async function setTransferStatus(
  db: PostgresClient,
  transferId: string,
  status: EmbeddingTransferStatus,
  lastError: string | null = null,
): Promise<void> {
  await db.withSystemScope((session) =>
    session.query(
      `update embedding_transfers
          set status = $2,
              last_error = $3,
              started_at = case when $2 = 'running' then coalesce(started_at, now()) else started_at end,
              updated_at = now()
        where transfer_id = $1`,
      [transferId, status, lastError],
    ),
  );
}

export async function recordTransferBatch(
  db: PostgresClient,
  transferId: string,
  rowCount: number,
  tokens: number,
): Promise<void> {
  await db.withSystemScope((session) =>
    session.query(
      `update embedding_transfers
          set embedded_rows = embedded_rows + $2,
              processed_tokens = processed_tokens + $3,
              updated_at = now()
        where transfer_id = $1`,
      [transferId, rowCount, tokens],
    ),
  );
}

/** The pointer change. One transaction, so a reader can never observe two active spaces (the partial
 *  unique index would reject it) and a crash cannot leave the transfer marked complete without the
 *  target being active. */
export async function flipTransfer(db: PostgresClient, transferId: string, targetSpaceId: string): Promise<void> {
  await db.withSystemScope(async (session) => {
    await session.query("update embedding_spaces set status = 'inactive' where status = 'active' and space_id <> $1", [targetSpaceId]);
    await session.query("update embedding_spaces set status = 'active', activated_at = now() where space_id = $1", [targetSpaceId]);
    await session.query(
      `update embedding_transfers
          set status = 'completed', completed_at = now(), updated_at = now(), last_error = null
        where transfer_id = $1`,
      [transferId],
    );
  });
}

/** Reconcile the seeded space with the deployment's env, once. A migration cannot read env, and the
 *  live install's existing 288 vectors must stay attached to the provider/model that actually
 *  produced them. After the first boot the row is user-owned: editing env no longer moves vectors. */
export async function reconcileLegacySpaceFromEnv(db: PostgresClient, env: NodeJS.ProcessEnv): Promise<void> {
  const spaces = await listSpaceRows(db);
  if (spaces.length !== 1) return;
  const [space] = spaces;
  if (!space || space.name !== 'legacy') return;

  const provider = env.DIBBLER_EMBEDDINGS_PROVIDER;
  const model = env.DIBBLER_EMBEDDINGS_MODEL;
  if (!provider || !model) return;

  // The env dimension is what the deployment asked for, but existing rows are the stronger fact:
  // pgvector will reject a query vector whose width differs from the stored one, and the old columns
  // were 2048 regardless of what .env said after the fact.
  //
  // `embeddings` is RLS-scoped, so this cannot be one system-scope read — that view has no
  // app.current_user_id and would report zero rows. Read the first vector under each member's scope
  // instead; the loop stops at the first row found.
  const userIds = await db.withSystemScope((session) =>
    session.query<{ user_id: string }>('select user_id from users order by user_id'),
  );
  let measured: number | null = null;
  for (const { user_id: userId } of userIds) {
    const rows = await db.withUserScope(userId, (session) =>
      session.query<{ dims: number | null }>(
        `select vector_dims(vector) as dims
           from embeddings
          where space_id = $1
          order by created_at
          limit 1`,
        [space.space_id],
      ),
    );
    if (rows[0]?.dims) {
      measured = rows[0].dims;
      break;
    }
  }
  const envDimension = Number(env.DIBBLER_EMBEDDINGS_OUTPUT_DIMENSION);
  const dimension = measured ?? (Number.isInteger(envDimension) && envDimension > 0 ? envDimension : space.dimension);
  const name = `${provider}:${model}:${dimension}`;

  await db.withSystemScope((session) =>
    session.query(
      `update embedding_spaces
          set name = $2, provider = $3, model = $4, dimension = $5
        where space_id = $1`,
      [space.space_id, name, provider, model, dimension],
    ),
  );
}
