/**
 * @file orchestrator/src/io/toolUsageLog.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — one tool_calls row per tool invocation
 * @description
 * The write side of the Usage page's tool-call tab. Called after a handler has finished and its
 * user-scoped transaction has closed — deliberately not inside that transaction, because
 * withSystemScope opens a second pool connection and nesting the two under load is how a pool
 * deadlocks. The call context (chat/agent_routine/system, task id, turn id) comes from the same
 * AsyncLocalStorage llmGate uses, so a tool call is grouped with the turn that made it.
 *
 * Logging is best-effort: a failure to write the audit row logs a warning and never fails the tool
 * call itself. A tool that worked must not be reported as broken because the usage table hiccuped.
 * No arguments or results are stored, only identity, latency and outcome.
 *
 * @api-declaration
 * logToolCall(db, fields) — inserts one row, swallowing its own write failures
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withSystemScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from './postgres.js';
import { getCallContext } from './llm/callContext.js';
import { log } from './logger.js';

export interface ToolCallLogFields {
  userId: string;
  toolName: string;
  domainId: string | null | undefined;
  /** Date.now() captured immediately before the handler ran. */
  startedAt: number;
  outcome: 'ok' | 'error';
  error?: string | null;
}

export async function logToolCall(db: PostgresClient, fields: ToolCallLogFields): Promise<void> {
  const context = getCallContext();
  const latencyMs = Math.max(0, Date.now() - fields.startedAt);
  const error = fields.error ? fields.error.slice(0, 500) : null;

  try {
    await db.withSystemScope((session) =>
      session.query(
        `insert into tool_calls
           (user_id, tool_name, domain_id, kind, task_id, turn_id, outcome, latency_ms, error)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          fields.userId,
          fields.toolName,
          fields.domainId ?? null,
          context?.kind ?? 'system',
          context?.taskId ?? `tool:${fields.toolName}`,
          context?.turnId ?? null,
          fields.outcome,
          latencyMs,
          error,
        ],
      ),
    );
  } catch (err) {
    log.warn(`tool usage log failed for "${fields.toolName}"`, err);
  }
}
