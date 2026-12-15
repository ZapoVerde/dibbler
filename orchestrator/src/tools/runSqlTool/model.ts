/**
 * @file orchestrator/src/tools/runSqlTool/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the run_sql statement classifier and result bounders
 * @description
 * Everything the run_sql tool decides about a statement without touching Postgres: which keyword
 * it starts with, whether that makes it a mutation (and therefore checkpoint-gated), whether a
 * cursor DECLARE failure is the one recognized incompatibility worth falling back from, and how a
 * fetched result is capped for the model's context window.
 *
 * The classifier is deliberately parser-free. Over-checkpointing `WITH … SELECT` is the safe
 * direction (docs/agent-sql.md D.4), and the keyword is never a security boundary — privileges on
 * the agent role are.
 *
 * The caps live here because both the cursor path (execute.ts) and the direct path (tool.ts) use
 * them, and the byte cap is applied by boundRows after the driver has already materialized a
 * non-query result. truncateForContext is the last resort when even one row does not fit.
 *
 * @api-declaration
 * firstKeyword(statement) — lower-cased first keyword, skipping leading whitespace/comments
 * isMutatingStatement(statement) — true unless the first keyword is a pure read
 * isRecognizedCursorIncompatibility(err, sentText) — only SQLSTATE 42601 at a DML token
 * capCell(value) / boundRows(rows, command, rowCount) — per-cell and whole-result caps
 * MAX_ROWS / MAX_CELL_CHARS / MAX_OUTPUT_BYTES / MAX_STATEMENT_CHARS / AUDIT_* — the caps
 * QUERY_FIRST_KEYWORDS / CURSOR_NAME / CURSOR_SAVEPOINT — the cursor path's vocabulary
 *
 * @contract
 *   assertions:
 *     purity:          pure (string classification and result bounding only)
 *     state_ownership: []
 *     external_io:     []
 */

import { truncateForContext } from '../../util/truncateForContext.js';

export const MAX_ROWS = 200;
export const MAX_CELL_CHARS = 2000;
export const MAX_OUTPUT_BYTES = 60_000;
export const MAX_STATEMENT_CHARS = 100_000;
export const AUDIT_STATEMENT_CHARS = 8_000;
export const AUDIT_ERROR_CHARS = 2_000;

export const CURSOR_NAME = 'agent_sql_cur';
export const CURSOR_SAVEPOINT = 'agent_sql_cursor_sp';
export const QUERY_FIRST_KEYWORDS = new Set(['select', 'values', 'table', 'with']);
const DATA_MODIFYING_KEYWORDS = new Set(['insert', 'update', 'delete', 'merge']);
/** First keywords that are pure reads — everything else (including `with`) is a mutation that
 *  requires a recovery checkpoint. Deliberately parser-free; over-checkpointing `WITH … SELECT`
 *  is the safe direction (docs/agent-sql.md D.4). */
const READ_FIRST_KEYWORDS = new Set(['select', 'values', 'table', 'show', 'explain']);

/** The statement's first keyword, skipping leading whitespace and line/block comments. Used to
 *  choose cursor-vs-direct execution and to decide whether a mutation needs a checkpoint — never
 *  as a security boundary (privileges are). */
export function firstKeyword(statement: string): string | undefined {
  let i = 0;
  const n = statement.length;
  while (i < n) {
    const ch = statement[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '-' && statement[i + 1] === '-') {
      i += 2;
      while (i < n && statement[i] !== '\n') i++;
    } else if (ch === '/' && statement[i + 1] === '*') {
      const end = statement.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    } else {
      break;
    }
  }
  const match = /^[a-zA-Z_]+/.exec(statement.slice(i));
  return match ? match[0].toLowerCase() : undefined;
}

export function isMutatingStatement(statement: string): boolean {
  const keyword = firstKeyword(statement);
  return keyword === undefined || !READ_FIRST_KEYWORDS.has(keyword);
}

export function isRecognizedCursorIncompatibility(err: unknown, sentText: string): boolean {
  const e = err as { code?: string; position?: string };
  if (e?.code !== '42601' || e.position === undefined) return false;
  const pos = Number(e.position);
  if (!Number.isFinite(pos) || pos < 1) return false;
  const token = /^[a-zA-Z_]+/.exec(sentText.slice(pos - 1))?.[0]?.toLowerCase();
  return token !== undefined && DATA_MODIFYING_KEYWORDS.has(token);
}

export function capCell(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS)}…[truncated]` : value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return `<${value.length} bytes>`;
  if (typeof value === 'object') {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined && serialized.length > MAX_CELL_CHARS) {
      return `${serialized.slice(0, MAX_CELL_CHARS)}…[truncated]`;
    }
  }
  return value;
}

export function boundRows(rows: Array<Record<string, unknown>>, command: string | undefined, rowCount: number) {
  const rowCapped = rows.length > MAX_ROWS;
  const payload: Record<string, unknown> = {
    command,
    rowCount,
    truncated: rowCapped,
    rows: rows.slice(0, MAX_ROWS).map((row) => {
      const capped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) capped[key] = capCell(value);
      return capped;
    }),
  };

  let json = JSON.stringify(payload);
  if (json.length > MAX_OUTPUT_BYTES) {
    payload.truncated = true;
    while ((payload.rows as unknown[]).length > 1 && json.length > MAX_OUTPUT_BYTES) {
      (payload.rows as unknown[]).pop();
      json = JSON.stringify(payload);
    }
    if (json.length > MAX_OUTPUT_BYTES) {
      const cut = truncateForContext(json, MAX_OUTPUT_BYTES);
      return {
        command,
        rowCount,
        truncated: true,
        note: 'row exceeded the output byte cap; a truncated JSON preview is included instead',
        preview: cut.text,
      };
    }
    payload.note = `output truncated to ${(payload.rows as unknown[]).length} row(s) to stay under the byte cap`;
  }
  return payload;
}
