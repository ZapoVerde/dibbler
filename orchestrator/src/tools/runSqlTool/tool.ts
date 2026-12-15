/**
 * @file orchestrator/src/tools/runSqlTool/tool.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — the run_sql tool: audit first, checkpoint gate, execute, outcome
 * @description
 * Runs ONE SQL statement as the agent's own Postgres identity (db/migrations/0042_agent_role.sh,
 * via the second pool io/agentDatabase.ts), never as dibbler_app. Registered core-side
 * (tools/coreTools.ts, wired in index.ts), so the capability can't reach a plugin.
 *
 * Block D adds the recovery gate: before a statement classified as a MUTATION, it calls
 * prepareCheckpoint, which must durably produce an encrypted pre-state checkpoint keyed to this
 * call's sql_audit id (io/recoveryCheckpoints.ts) — otherwise the mutation is refused and reads
 * continue. A mutation never runs without a durably-ready checkpoint (D.3). Reads skip the gate.
 *
 * The order is the contract. Audit is Block B's, unchanged: a committed 'attempted' row on the app
 * connection before execution, fail-closed, then a best-effort outcome. The gate is next, so a
 * refused mutation still has an outcome row. Only then does execute.ts touch the agent connection
 * — a separate transaction/connection from the audit — and the outcome write is best-effort: if it
 * fails, the committed 'attempted' row remains.
 *
 * No fallback to the app pool. agentDb is required by the factory; when absent the tool isn't
 * built at all (coreTools.ts returns []).
 *
 * @api-declaration
 * createRunSqlTool({ agentDb, auditDb, prepareCheckpoint }) — the run_sql RegisteredTool
 * PrepareCheckpointResult — { ok: true } | { ok: false, error }
 * RunSqlDeps — the two clients plus the injected checkpoint gate
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the injected clients; a checkpoint via appDb)
 *     state_ownership: []
 *     external_io:     [Postgres (agent connection + app/audit connection)]
 */

import { randomUUID } from 'node:crypto';
import { log } from '../../io/logger.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { RegisteredTool } from '../../orchestrator/toolRegistry.js';
import { getCallContext } from '../../io/llm/callContext.js';
import { executeOneStatement } from './execute.js';
import {
  AUDIT_ERROR_CHARS,
  AUDIT_STATEMENT_CHARS,
  MAX_STATEMENT_CHARS,
  boundRows,
  isMutatingStatement,
} from './model.js';

export type PrepareCheckpointResult = { ok: true } | { ok: false; error: string };

export interface RunSqlDeps {
  /** The agent identity's client (Block A). Required — there is no app-pool fallback. */
  agentDb: PostgresClient;
  /** The orchestrator's app client: sql_audit writes, plus the checkpoint protocol. */
  auditDb: PostgresClient;
  /** Durable pre-state gate for mutations. Returns ok only when a checkpoint is durably ready;
   *  any other result is a refusal the tool must honour. Injected so tests can stub it. */
  prepareCheckpoint: (sqlAuditId: string, userId: string) => Promise<PrepareCheckpointResult>;
}

export function createRunSqlTool({ agentDb, auditDb, prepareCheckpoint }: RunSqlDeps): RegisteredTool {
  async function writeOutcome(
    userId: string,
    auditId: string,
    status: 'succeeded' | 'failed',
    command: string | undefined,
    rowCount: number,
    error: string | undefined,
    durationMs: number,
  ): Promise<void> {
    try {
      await auditDb.withUserScope(userId, (session) =>
        session.query(
          `update sql_audit
              set status = $1, command = $2, row_count = $3, duration_ms = $4, error = $5, finished_at = now()
            where sql_audit_id = $6`,
          [status, command ?? null, rowCount, durationMs, error ? error.slice(0, AUDIT_ERROR_CHARS) : null, auditId],
        ),
      );
    } catch (err) {
      log.error('run_sql: audit outcome update failed; the attempted row remains (status=attempted)', { auditId });
      log.error('run_sql: audit outcome update error detail', err);
    }
  }

  return {
    definition: {
      name: 'run_sql',
      description:
        "Run exactly one SQL statement against this user's data, as the restricted agent database user. Multiple statements in one call are rejected. You may create and evolve your own tables and indexes in the `agent` schema (e.g. `create table agent.receipts (...)`); application tables can be read and written but their structure cannot be changed. Unqualified names resolve to application tables first, so address your own objects as `agent.<name>`. Results are capped at 200 rows, so add your own WHERE/ORDER BY/LIMIT for large tables. Writes are protected by a recovery checkpoint and may be temporarily refused if recovery capacity is unavailable.",
      parameters: {
        type: 'object',
        properties: {
          statement: { type: 'string', description: 'A single SQL statement.' },
        },
        required: ['statement'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const raw = (args as { statement?: unknown } | null)?.statement;
      const statement = typeof raw === 'string' ? raw.trim() : '';
      if (!statement) return { error: 'statement is required and must be a non-empty string' };
      if (statement.length > MAX_STATEMENT_CHARS) {
        return { error: `statement exceeds ${MAX_STATEMENT_CHARS} characters` };
      }

      const callCtx = getCallContext();
      const taskId = callCtx?.taskId ?? 'unknown';
      const unattended = callCtx?.kind === 'agent_routine';
      const auditId = randomUUID();

      // 1. Fail closed: record the attempt in its own committed transaction BEFORE anything runs.
      try {
        await auditDb.withUserScope(ctx.userId, (session) =>
          session.query(
            `insert into sql_audit (sql_audit_id, user_id, task_id, unattended, statement, status)
             values ($1, $2, $3, $4, $5, 'attempted')`,
            [auditId, ctx.userId, taskId, unattended, statement.slice(0, AUDIT_STATEMENT_CHARS)],
          ),
        );
      } catch (err) {
        log.error('run_sql: audit attempt insert failed; refusing to execute', err);
        return { error: 'SQL refused: the audit trail is unavailable.' };
      }

      // 2. Recovery gate: a mutation must have a durably-ready pre-state checkpoint, else refuse.
      if (isMutatingStatement(statement)) {
        const prepared = await prepareCheckpoint(auditId, ctx.userId);
        if (!prepared.ok) {
          await writeOutcome(ctx.userId, auditId, 'failed', undefined, 0, prepared.error, 0);
          return { error: prepared.error };
        }
      }

      // 3. Execute on the agent connection (a separate transaction/connection from the audit).
      const startedAt = Date.now();
      let status: 'succeeded' | 'failed' = 'succeeded';
      let command: string | undefined;
      let rowCount = 0;
      let rows: Array<Record<string, unknown>> = [];
      let errorMessage: string | undefined;
      try {
        const result = await agentDb.withUserScope(
          ctx.userId,
          (session) => executeOneStatement(session, statement),
          { readOnly: unattended },
        );
        command = result.command;
        rowCount = result.rowCount;
        rows = result.rows;
      } catch (err) {
        status = 'failed';
        errorMessage = err instanceof Error ? err.message : String(err);
      }
      const durationMs = Date.now() - startedAt;

      // 4. Best-effort outcome. If this fails the committed 'attempted' row remains.
      await writeOutcome(ctx.userId, auditId, status, command, rowCount, errorMessage, durationMs);

      if (status === 'failed') return { error: errorMessage };
      return boundRows(rows, command, rowCount);
    },
  };
}
