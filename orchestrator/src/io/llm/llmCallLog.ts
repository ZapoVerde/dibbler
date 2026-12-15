/**
 * @file orchestrator/src/io/llm/llmCallLog.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — one llm_calls row per provider attempt
 * @description
 * Split out of llmGate.ts when failover gave the gate a second attempt per turn: each attempt
 * needs its own row, attributed to the provider that actually ran, so a fallen-back turn is
 * visible as "primary error, fallback ok" rather than one anonymous call. The HTTP server's
 * failure during this insert is fatal (same as the old inline insert); usage accounting is not a
 * best-effort side channel.
 *
 * @api-declaration
 * CallIdentity — { model, connectionId, connectionName, turnId }
 * logCall(db, fields) — inserts one llm_calls row
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';

export interface CallIdentity {
  model: string | null;
  connectionId: string | null;
  connectionName: string | null;
  turnId: string | null;
}

export async function logCall(
  db: PostgresClient,
  fields: {
    userId: string;
    kind: string;
    taskId: string;
    jobId: string | null;
    outcome: 'ok' | 'refused' | 'error';
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    cachedInputTokens: number | null;
    cacheWriteTokens: number | null;
    reasoningTokens: number | null;
    costUsd: number | null;
    reason: string | null;
  } & CallIdentity,
): Promise<void> {
  await db.withSystemScope((session) =>
    session.query(
      `insert into llm_calls
         (user_id, kind, task_id, job_id, outcome,
          prompt_tokens, completion_tokens, total_tokens,
          model, connection_id, connection_name,
          cached_input_tokens, cache_write_tokens, reasoning_tokens,
          cost_usd, turn_id, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        fields.userId,
        fields.kind,
        fields.taskId,
        fields.jobId,
        fields.outcome,
        fields.promptTokens,
        fields.completionTokens,
        fields.totalTokens,
        fields.model,
        fields.connectionId,
        fields.connectionName,
        fields.cachedInputTokens,
        fields.cacheWriteTokens,
        fields.reasoningTokens,
        fields.costUsd,
        fields.turnId,
        fields.reason,
      ],
    ),
  );
}
