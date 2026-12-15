/**
 * @file orchestrator/src/tools/runSqlTool/execute.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — one SQL statement on the agent connection: cursor for reads, direct otherwise
 * @description
 * The single place run_sql talks to Postgres, and only through the caller's DbSession — it never
 * opens a connection, chooses a user or writes an audit row.
 *
 * One statement is enforced by Postgres, not by splitting text: statements go through
 * DbSession.execute -> the extended query protocol, whose Parse step rejects multiple commands
 * (a multi-statement input also fails inside the cursor's DECLARE). This is the same mechanism
 * that keeps a call from disabling the statement timeout and running an unbounded query in one.
 *
 * Bounded results happen before the driver materializes them for the unbounded case: a query-shaped
 * statement runs behind a server-side cursor and only FETCH FORWARD MAX_ROWS+1 rows. Non-query
 * statements execute directly and are capped post-fetch (the documented residual limitation for
 * a large RETURNING).
 *
 * The cursor fallback fires ONLY for a recognized cursor-incompatibility (SQLSTATE 42601 whose
 * position is a data-modifying keyword, i.e. a WITH ... INSERT); every other error propagates,
 * never retried. The savepoint is what makes that fallback safe: a failed DECLARE leaves the
 * transaction aborted, so it must be rolled back before the statement can run directly.
 *
 * @api-declaration
 * executeOneStatement(session, statement) — { rows, command?, rowCount }; cursor-fetched for
 *   select/values/table/with, direct otherwise
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres via the caller's session)
 *     state_ownership: []
 *     external_io:     [Postgres (agent connection)]
 */

import type { DbSession } from '../../io/postgres.js';
import {
  CURSOR_NAME,
  CURSOR_SAVEPOINT,
  MAX_ROWS,
  QUERY_FIRST_KEYWORDS,
  firstKeyword,
  isRecognizedCursorIncompatibility,
} from './model.js';

export async function executeOneStatement(
  session: DbSession,
  statement: string,
): Promise<{ rows: Array<Record<string, unknown>>; command?: string; rowCount: number }> {
  const keyword = firstKeyword(statement);
  if (keyword !== undefined && QUERY_FIRST_KEYWORDS.has(keyword)) {
    const declareText = `declare ${CURSOR_NAME} no scroll cursor for ${statement}`;
    await session.query(`savepoint ${CURSOR_SAVEPOINT}`);
    try {
      await session.execute(declareText);
    } catch (err) {
      if (isRecognizedCursorIncompatibility(err, declareText)) {
        await session.query(`rollback to savepoint ${CURSOR_SAVEPOINT}`);
        const direct = await session.execute(statement);
        return { rows: direct.rows, command: direct.command, rowCount: direct.rowCount };
      }
      throw err;
    }
    const fetched = await session.execute(`fetch forward ${MAX_ROWS + 1} from ${CURSOR_NAME}`);
    await session.query(`close ${CURSOR_NAME}`);
    return { rows: fetched.rows, command: 'FETCH', rowCount: fetched.rows.length };
  }

  const direct = await session.execute(statement);
  return { rows: direct.rows, command: direct.command, rowCount: direct.rowCount };
}
