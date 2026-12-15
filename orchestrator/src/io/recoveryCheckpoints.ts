/**
 * @file orchestrator/src/io/recoveryCheckpoints.ts
 * @stamp 2026-10-18
 * @architectural-role IO Wrapper — the operation-linked checkpoint protocol (docs/agent-sql.md D)
 * @description
 * The orchestrator half of Block D. Before run_sql runs a mutation it calls
 * prepareMutationCheckpoint, which (a) checks recovery health, (b) inserts a `requested`
 * recovery_checkpoints row keyed by a fresh checkpoint_id, and (c) polls that exact row until it
 * is durably `ready` or terminal. Only a `ready` row with bytes > 0 and a sha256 proceeds; a
 * `failed`/`expired` row, a timeout, a query error, or an ambiguous `ready` row refuses the
 * mutation. The mutation must never run without a durably-ready checkpoint (D.3).
 *
 * The checkpoint itself is produced by the backup sidecar's worker (io is the queue, not the
 * dump): run_sql only speaks the protocol through these system-scoped tables. All access is
 * withSystemScope — recovery_checkpoints/recovery_worker_heartbeat are system-scoped, granted to
 * dibbler_app and never to dibbler_agent.
 *
 * @api-declaration
 * recoveryConfigFromEnv(env) / DEFAULT_RECOVERY_CONFIG — budgets and poll timings
 * readRecoveryHealth(db, cfg) — {ok, reason?, dbSizeBytes, usageBytes}
 * prepareMutationCheckpoint(db, cfg, {sqlAuditId, userId}) — ok, or a refusal reason
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected app client)
 *     state_ownership: []
 *     external_io:     [Postgres (app connection)]
 */

import { randomUUID } from 'node:crypto';
import { log } from './logger.js';
import type { PostgresClient } from './postgres.js';

export interface RecoveryConfig {
  /** Hard limit for the full-dump strategy: pg_database_size(current_database()) beyond this
   *  disables agent mutations until the strategy changes. */
  maxDbBytes: number;
  /** Hard recovery-storage budget; GC never evicts protected points to satisfy it. */
  budgetBytes: number;
  pollTimeoutMs: number;
  pollIntervalMs: number;
  /** A heartbeat older than this means the worker is down → fail closed. */
  workerHeartbeatMaxMs: number;
}

export const DEFAULT_RECOVERY_CONFIG: RecoveryConfig = {
  maxDbBytes: 256 * 1024 * 1024,
  budgetBytes: 2 * 1024 * 1024 * 1024,
  pollTimeoutMs: 30_000,
  pollIntervalMs: 500,
  workerHeartbeatMaxMs: 15_000,
};

function num(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function recoveryConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RecoveryConfig {
  return {
    maxDbBytes: num(env.DIBBLER_RECOVERY_MAX_DB_BYTES, DEFAULT_RECOVERY_CONFIG.maxDbBytes),
    budgetBytes: num(env.DIBBLER_RECOVERY_BUDGET_BYTES, DEFAULT_RECOVERY_CONFIG.budgetBytes),
    pollTimeoutMs: num(env.DIBBLER_RECOVERY_POLL_TIMEOUT_MS, DEFAULT_RECOVERY_CONFIG.pollTimeoutMs),
    pollIntervalMs: num(env.DIBBLER_RECOVERY_POLL_INTERVAL_MS, DEFAULT_RECOVERY_CONFIG.pollIntervalMs),
    workerHeartbeatMaxMs: num(env.DIBBLER_RECOVERY_WORKER_MAX_MS, DEFAULT_RECOVERY_CONFIG.workerHeartbeatMaxMs),
  };
}

export type RecoveryHealthReason = 'db_too_large' | 'over_budget' | 'worker_down';

export interface RecoveryHealth {
  ok: boolean;
  reason?: RecoveryHealthReason;
  dbSizeBytes: number;
  usageBytes: number;
}

/** Reads the exact metrics run_sql's admission gate uses: pg_database_size(current_database())
 *  (total on-disk size incl. indexes/TOAST), the sum of live checkpoint bytes, and the worker
 *  heartbeat. Any non-ok reason disables agent mutations; reads are unaffected. */
export async function readRecoveryHealth(db: PostgresClient, cfg: RecoveryConfig): Promise<RecoveryHealth> {
  return db.withSystemScope(async (session) => {
    const [size] = await session.query<{ size: string }>(
      'select pg_database_size(current_database())::text as size',
    );
    const [usage] = await session.query<{ bytes: string }>(
      `select coalesce(sum(bytes), 0)::text as bytes from recovery_checkpoints
        where status = 'ready' and deleted_at is null`,
    );
    const [hb] = await session.query<{ seen: string | null }>(
      'select max(last_seen_at)::text as seen from recovery_worker_heartbeat',
    );
    const dbSizeBytes = Number(size?.size ?? 0);
    const usageBytes = Number(usage?.bytes ?? 0);
    const base = { dbSizeBytes, usageBytes };
    if (dbSizeBytes > cfg.maxDbBytes) return { ok: false, reason: 'db_too_large', ...base };
    if (usageBytes >= cfg.budgetBytes) return { ok: false, reason: 'over_budget', ...base };
    const workerDown = hb?.seen == null || Date.now() - Date.parse(hb.seen) > cfg.workerHeartbeatMaxMs;
    if (workerDown) return { ok: false, reason: 'worker_down', ...base };
    return { ok: true, ...base };
  });
}

async function requestCheckpoint(
  db: PostgresClient,
  args: { checkpointId: string; sqlAuditId: string; userId: string },
): Promise<void> {
  await db.withSystemScope((session) =>
    session.query(
      `insert into recovery_checkpoints (checkpoint_id, sql_audit_id, user_id, status)
       values ($1, $2, $3, 'requested')`,
      [args.checkpointId, args.sqlAuditId, args.userId],
    ),
  );
}

interface CheckpointRow {
  status: string;
  bytes: string | null;
  sha256: string | null;
  object_key: string | null;
  error: string | null;
}

async function awaitCheckpoint(
  db: PostgresClient,
  checkpointId: string,
  cfg: RecoveryConfig,
): Promise<{ ready: true } | { ready: false; reason: string; error?: string }> {
  const deadline = Date.now() + cfg.pollTimeoutMs;
  for (;;) {
    const rows = await db.withSystemScope((session) =>
      session.query<CheckpointRow>(
        `select status, bytes::text as bytes, sha256, object_key, error
           from recovery_checkpoints where checkpoint_id = $1`,
        [checkpointId],
      ),
    );
    const row = rows[0];
    if (!row) return { ready: false, reason: 'missing' };
    if (row.status === 'ready') {
      // A `ready` row is only trustworthy with a real artifact: non-zero bytes and a sha256.
      if (row.bytes != null && Number(row.bytes) > 0 && row.sha256) return { ready: true };
      return { ready: false, reason: 'ambiguous' };
    }
    if (row.status === 'failed' || row.status === 'expired') {
      return { ready: false, reason: row.status, error: row.error ?? undefined };
    }
    if (Date.now() >= deadline) return { ready: false, reason: 'timeout' };
    await new Promise((resolve) => setTimeout(resolve, cfg.pollIntervalMs));
  }
}

async function abandonCheckpoint(db: PostgresClient, checkpointId: string): Promise<void> {
  await db.withSystemScope((session) =>
    session.query(
      `update recovery_checkpoints set status = 'expired', error = 'abandoned by orchestrator'
        where checkpoint_id = $1 and status in ('requested', 'claimed')`,
      [checkpointId],
    ),
  );
}

export type PrepareCheckpointResult = { ok: true; checkpointId: string } | { ok: false; error: string };

/** The admission gate + request + durable-ready wait, in one call. Returns ok only when a
 *  checkpoint is durably ready; any other path returns a refusal the caller must honour. */
export async function prepareMutationCheckpoint(
  db: PostgresClient,
  cfg: RecoveryConfig,
  args: { sqlAuditId: string; userId: string },
): Promise<PrepareCheckpointResult> {
  const health = await readRecoveryHealth(db, cfg);
  if (!health.ok) {
    return { ok: false, error: `writes disabled: recovery ${health.reason}` };
  }

  const checkpointId = randomUUID();
  try {
    await requestCheckpoint(db, { checkpointId, sqlAuditId: args.sqlAuditId, userId: args.userId });
  } catch (err) {
    log.error('recovery: failed to request a checkpoint; refusing the mutation', err);
    return { ok: false, error: 'writes disabled: could not request a recovery checkpoint' };
  }

  const result = await awaitCheckpoint(db, checkpointId, cfg);
  if (!result.ready) {
    await abandonCheckpoint(db, checkpointId).catch((err) =>
      log.error('recovery: failed to abandon a checkpoint request (harmless)', err),
    );
    const detail = result.error ? `: ${result.error}` : '';
    return { ok: false, error: `writes disabled: recovery checkpoint ${result.reason}${detail}` };
  }
  return { ok: true, checkpointId };
}
