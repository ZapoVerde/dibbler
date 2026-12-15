/**
 * @file orchestrator/src/io/embeddingSpaces/transferLoop.ts
 * @stamp 2026-11-13
 * @architectural-role Orchestrator — the resumable backfill worker
 * @description
 * One timer, one open transfer at a time. Each tick takes a small batch from whichever member still
 * has rows missing the target space, embeds it with the target provider, writes it inside that
 * member's scoped session, and records how much it did. The next tick asks the database what is
 * still missing — there is no cursor to get out of step after a crash, and a row that already has
 * the target vector is never selected again.
 *
 * A pause is checked between batches, not inside one, so the worst case is one batch finishing
 * after the click. That is deliberate: a half-written batch would be the only way to re-embed a
 * completed row. `failed` keeps the row and its error so Start can retry it; the UI never has to
 * recreate the plan and lose the original estimate.
 *
 * The loop starts running transfers on boot as well as new ones. A deploy should not silently
 * abandon a backfill that was halfway through (that is the reason the status is in Postgres at all).
 *
 * @api-declaration
 * startEmbeddingTransferLoop({ db, spaces, intervalMs? }) — starts the timer, returns a stop function
 *
 * @contract
 *   assertions:
 *     purity:          impure (timers, Postgres, provider network calls)
 *     state_ownership: [the one in-flight tick guard and the timer]
 *     external_io:     [Postgres, provider embeddings APIs]
 */

import { log } from '../logger.js';
import type { DbSession, PostgresClient } from '../postgres.js';
import { toPgVectorLiteral } from '../../util/pgvector.js';
import { estimateTokens } from './service.js';
import type { EmbeddingSpaceService, EmbeddingSubjectKind } from './types.js';

const BATCH_SIZE = 32;
const MAX_BATCHES_PER_TICK = 8;

interface PendingRow {
  kind: EmbeddingSubjectKind;
  subjectId: string;
  text: string;
}

export function startEmbeddingTransferLoop(deps: {
  db: PostgresClient;
  spaces: EmbeddingSpaceService;
  intervalMs?: number;
}): () => void {
  const intervalMs = deps.intervalMs ?? 1500;
  let running = false;

  async function processOneTransfer(): Promise<void> {
    const transfer = await deps.spaces.openTransfer();
    if (!transfer || transfer.status !== 'running') return;
    const target = await deps.spaces.getSpace(transfer.target_space_id);
    if (!target) {
      await deps.spaces.markTransferFailed(transfer.transfer_id, 'the target space no longer exists');
      return;
    }

    const provider = await deps.spaces.providerForSpace(target);

    for (let i = 0; i < MAX_BATCHES_PER_TICK; i++) {
      const current = await deps.spaces.openTransfer();
      if (!current || current.transfer_id !== transfer.transfer_id || current.status !== 'running') return;

      const batch = await deps.spaces.nextMissingBatch(target.space_id, BATCH_SIZE);
      if (!batch) {
        await deps.spaces.completeTransfer(transfer.transfer_id);
        log.info('embedding transfer complete; active space flipped', {
          transferId: transfer.transfer_id,
          targetSpace: target.name,
          embeddedRows: current.embedded_rows,
          processedTokens: Number(current.processed_tokens),
        });
        return;
      }

      const texts = batch.rows.map((row) => row.text);
      const vectors = await provider.embedDocuments(texts);

      // One session per member per batch, because transfer rows span both chunk tables and each
      // insert must run under that member's RLS scope.
      await deps.db.withUserScope(batch.userId, async (session: DbSession) => {
        const byKind = new Map<EmbeddingSubjectKind, { rows: PendingRow[]; vectors: number[][] }>();
        batch.rows.forEach((row, index) => {
          const entry = byKind.get(row.kind) ?? { rows: [], vectors: [] };
          entry.rows.push(row);
          entry.vectors.push(vectors[index]!);
          byKind.set(row.kind, entry);
        });
        for (const [kind, entry] of byKind) {
          // `writeVectors` is per subject in the public runtime. The transfer writes many subjects
          // in one statement instead of N round trips; keeping that SQL here would duplicate the
          // table shape, so it goes through the same insert shape with a batch helper below.
          await writeMany(session, batch.userId, target.space_id, kind, entry.rows, entry.vectors);
        }
      });

      await deps.spaces.recordBatch(transfer.transfer_id, batch.rows.length, estimateTokens(texts));
    }

    // The per-tick cap was reached; the next tick continues from what is still missing. Logging is
    // intentionally quiet here — this is normal progress, not an event.
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await processOneTransfer();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error('embedding transfer tick failed', err);
      const open = await deps.spaces.openTransfer();
      if (open && open.status === 'running') {
        await deps.spaces.markTransferFailed(open.transfer_id, message);
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  // A deploy that introduces a running transfer has no reason to wait 1.5s for the first visible
  // progress; also resumes an interrupted one as soon as the process is up.
  void tick();

  return () => clearInterval(timer);
}

/** The transfer's multi-row insert. Kept beside the loop rather than in the public service because
 *  it is the only caller and the parameters are positional by design. */
async function writeMany(
  session: DbSession,
  userId: string,
  spaceId: string,
  kind: EmbeddingSubjectKind,
  rows: PendingRow[],
  vectors: number[][],
): Promise<void> {
  const values: string[] = [];
  const params: unknown[] = [kind, spaceId, userId];
  for (const [index, row] of rows.entries()) {
    params.push(row.subjectId, toPgVectorLiteral(vectors[index]!));
    values.push(`($1, $${params.length - 1}, $2, $3, $${params.length})`);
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
