/**
 * @file orchestrator/src/io/embeddingSpaces/coverage.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — what a space is missing, and the next honest batch to fill it
 * @description
 * Every missing-row count and every batch selection is a NOT EXISTS against `embeddings` for the
 * target space. That is the whole resumability mechanism: a row with the target vector is never
 * selected again, so stop/resume and a mid-batch failure cannot re-embed completed work. A cursor
 * would be a second source of truth that can disagree with the table after a crash.
 *
 * Scope is per member, not system-wide, because `embeddings` carries RLS (db/migrations/0127).
 * `withSystemScope` sets no app.current_user_id, so it would see zero rows; the transfer runner
 * therefore walks members and opens a scoped session for each. Household scale makes that cheap,
 * and it is the same rule every other user-scoped read follows.
 *
 * Only document chunks and chat chunks count. Document-level vectors are legacy and never searched,
 * and note vectors are deliberately not migrated (0127's preamble) — counting them would make a
 * transfer that can never reach zero.
 *
 * The token number is `ceil(characters / 4)` over the same missing rows, labelled an estimate
 * everywhere it appears. It exists so Activate can say what a transfer is likely to cost before it
 * runs; embedding spend is otherwise unmetered (`llm_calls` covers chat only).
 *
 * @api-declaration
 * coverageFor(db, spaceId) — summed missing rows and estimate across every member
 * missingBatchForUser(db, userId, spaceId, limit) — the next NOT EXISTS batch for one member
 * listUserIds(db) — the members a transfer has to walk
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via scoped sessions)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import type { EmbeddingCoverage, EmbeddingSubjectKind } from './types.js';

interface MissingRow {
  subject_kind: EmbeddingSubjectKind;
  subject_id: string;
  content: string;
}

export interface MissingBatchRow {
  kind: EmbeddingSubjectKind;
  subjectId: string;
  text: string;
}

const MISSING_ROWS_SQL = `
  select 'document_chunk'::text as subject_kind, c.chunk_id as subject_id, c.content
    from document_chunks c
   where c.user_id = $1
     and not exists (
       select 1 from embeddings e
        where e.subject_kind = 'document_chunk'
          and e.subject_id = c.chunk_id
          and e.space_id = $2
     )
  union all
  select 'chat_chunk'::text as subject_kind, c.chunk_id as subject_id, c.content
    from chat_chunks c
   where c.user_id = $1
     and not exists (
       select 1 from embeddings e
        where e.subject_kind = 'chat_chunk'
          and e.subject_id = c.chunk_id
          and e.space_id = $2
     )
`;

export async function listUserIds(db: PostgresClient): Promise<string[]> {
  const rows = await db.withSystemScope((session) =>
    session.query<{ user_id: string }>('select user_id from users order by user_id'),
  );
  return rows.map((row) => row.user_id);
}

export async function coverageFor(db: PostgresClient, spaceId: string): Promise<EmbeddingCoverage> {
  const userIds = await listUserIds(db);
  let totalRows = 0;
  let missingRows = 0;
  let estimatedTokens = 0;

  for (const userId of userIds) {
    const result = await db.withUserScope(userId, async (session) => {
      const [counts] = await session.query<{ total: number | string; missing: number | string }>(
        `select
           (select count(*) from document_chunks where user_id = $1)
             + (select count(*) from chat_chunks where user_id = $1) as total,
           (select count(*) from (${MISSING_ROWS_SQL}) missing) as missing`,
        [userId, spaceId],
      );
      const [estimate] = await session.query<{ tokens: number | string }>(
        `select coalesce(sum(ceil(length(content) / 4.0)), 0) as tokens
           from (${MISSING_ROWS_SQL}) missing`,
        [userId, spaceId],
      );
      return {
        total: Number(counts?.total ?? 0),
        missing: Number(counts?.missing ?? 0),
        tokens: Number(estimate?.tokens ?? 0),
      };
    });
    totalRows += result.total;
    missingRows += result.missing;
    estimatedTokens += result.tokens;
  }

  return {
    totalRows,
    embeddedRows: totalRows - missingRows,
    missingRows,
    estimatedTokens,
  };
}

export async function missingBatchForUser(
  db: PostgresClient,
  userId: string,
  spaceId: string,
  limit: number,
): Promise<MissingBatchRow[]> {
  return db.withUserScope(userId, async (session) => {
    const rows = await session.query<MissingRow>(
      `select subject_kind, subject_id, content
         from (${MISSING_ROWS_SQL}) missing
        order by subject_kind, subject_id
        limit $3`,
      [userId, spaceId, limit],
    );
    return rows.map((row) => ({ kind: row.subject_kind, subjectId: row.subject_id, text: row.content }));
  });
}

/** One member's share of the missing count. The runner uses it to skip members with no work without
 *  fetching a batch. */
export async function missingForUser(db: PostgresClient, userId: string, spaceId: string): Promise<number> {
  return db.withUserScope(userId, async (session) => {
    const [row] = await session.query<{ missing: number | string }>(
      `select count(*) as missing from (${MISSING_ROWS_SQL}) missing`,
      [userId, spaceId],
    );
    return Number(row?.missing ?? 0);
  });
}
