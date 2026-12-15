/**
 * @file orchestrator/src/io/postgres.ts
 * @stamp 2026-10-18
 * @architectural-role IO Wrapper — Postgres access, scoped per request
 * @description
 * The only module allowed to open a database connection. Every user-facing query runs inside
 * withUserScope(userId, fn): a transaction that sets app.current_user_id via set_config(...,
 * true) before fn runs, so the RLS policies from db/migrations/0002_schema.sql (which read
 * app_current_user_id()) enforce themselves against whatever this module was told the request's
 * user is — never against anything a query or its caller claims about itself
 * (principles.md §4). set_config's value is passed as a bound parameter, not interpolated,
 * so a hostile userId can't inject SQL through the scoping call itself.
 *
 * withSystemScope(fn) is the same transaction/rollback shape minus the set_config call, for
 * tables with no per-user meaning at all — currently only provider_credentials
 * (db/migrations/0008_provider_credentials.sql), which is exempt from RLS the same way `users`
 * itself is. Never use this for a user_id-scoped table; it does not set app.current_user_id, so
 * RLS policies that read it would silently see no scope at all rather than the caller's identity.
 *
 * withUserScope's optional `readOnly` runs SET TRANSACTION READ ONLY immediately after BEGIN,
 * before the set_config call (Postgres requires it to precede any query in the block). That makes
 * Postgres itself reject any write in an unattended (agent_routine) run
 * (orchestrator/src/tools/runSqlTool.ts) — a permission the SQL text cannot talk its way around,
 * unlike a "does this look like a SELECT" string check.
 *
 * execute(sql) is the single-statement path (also used only by run_sql today): it sends the text
 * through the extended query protocol (queryMode: 'extended'), whose Parse step rejects more than
 * one command in one message ("cannot insert multiple commands into a prepared statement"). That
 * is the real, PostgreSQL-aware one-statement enforcement — not a semicolon split — and it also
 * surfaces the command tag / row count that query() discards.
 *
 * Callers only ever see DbSession (query/execute only) inside the callback — never the pool or a
 * raw client — so nothing downstream can open a second, differently-scoped connection mid-request.
 *
 * @api-declaration
 * createPostgresClient(pool) — pool only needs a `connect()` returning a pg-Client-shaped
 *   object; production code passes a real pg.Pool, tests pass a fake satisfying the same shape
 * PostgresClient.withUserScope(userId, fn, options?) — runs fn(session) inside a scoped
 *   transaction, committing on success and rolling back if fn throws; options.readOnly makes the
 *   transaction read-only
 * PostgresClient.withSystemScope(fn) — same, for tables with no user_id at all
 *
 * @contract
 *   assertions:
 *     purity:          impure (network I/O to Postgres)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from './logger.js';

export interface DbResult<T = Record<string, unknown>> {
  rows: T[];
  /** The command tag Postgres reported (SELECT/INSERT/UPDATE/...), when the driver supplied one. */
  command?: string;
  /** Rows returned (SELECT) or affected (INSERT/UPDATE/DELETE), per the command tag. */
  rowCount: number;
}

export interface DbSession {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Single-statement execution via the extended query protocol — see the file header. */
  execute<T = Record<string, unknown>>(sql: string): Promise<DbResult<T>>;
}

export interface PostgresClient {
  withUserScope<T>(
    userId: string,
    fn: (session: DbSession) => Promise<T>,
    options?: { readOnly?: boolean },
  ): Promise<T>;
  withSystemScope<T>(fn: (session: DbSession) => Promise<T>): Promise<T>;
}

export interface PoolClient {
  query(
    sql: string | { text: string; queryMode?: 'extended' | 'simple' },
    params?: unknown[],
  ): Promise<{ rows: unknown[]; command?: string; rowCount?: number | null }>;
  release(): void;
}

export interface Pool {
  connect(): Promise<PoolClient>;
}

async function inTransaction<T>(
  pool: Pool,
  scopeLabel: string,
  setupScope: (client: PoolClient) => Promise<void>,
  fn: (session: DbSession) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Postgres requires SET TRANSACTION to precede any query in the block, so it goes before
    // setupScope's set_config call.
    if (readOnly) await client.query('SET TRANSACTION READ ONLY');
    await setupScope(client);

    const session: DbSession = {
      query: async <R>(sql: string, params?: unknown[]) => {
        const result = await client.query(sql, params);
        return result.rows as R[];
      },
      execute: async <R>(sql: string) => {
        const result = await client.query({ text: sql, queryMode: 'extended' });
        return { rows: result.rows as R[], command: result.command, rowCount: result.rowCount ?? result.rows.length };
      },
    };

    const value = await fn(session);
    await client.query('COMMIT');
    return value;
  } catch (err) {
    await client.query('ROLLBACK').catch((rollbackErr) => {
      log.error('rollback failed after an earlier error', rollbackErr);
    });
    log.error(`${scopeLabel} failed`, err);
    throw err;
  } finally {
    client.release();
  }
}

export function createPostgresClient(pool: Pool): PostgresClient {
  return {
    withUserScope<T>(
      userId: string,
      fn: (session: DbSession) => Promise<T>,
      options?: { readOnly?: boolean },
    ): Promise<T> {
      return inTransaction(
        pool,
        `withUserScope(${userId})`,
        (client) => client.query("select set_config('app.current_user_id', $1, true)", [userId]).then(() => undefined),
        fn,
        options?.readOnly ?? false,
      );
    },

    withSystemScope<T>(fn: (session: DbSession) => Promise<T>): Promise<T> {
      return inTransaction(pool, 'withSystemScope', async () => undefined, fn);
    },
  };
}
