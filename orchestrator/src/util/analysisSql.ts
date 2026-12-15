/**
 * @file orchestrator/src/util/analysisSql.ts
 * @stamp 2026-11-04
 * @architectural-role Pure Function — the read-only SQL envelope and CSV rendering the analyze
 *   tool uses before anything reaches Python
 * @description
 * Python never gets a database connection. The orchestrator runs one bounded, read-only query
 * through the same agent identity run_sql uses, renders the result as CSV, and hands that text to
 * the sandbox. This module is the pure half of that: it rejects statements that are obviously not
 * reads, wraps a read so Postgres cannot return more than the row cap, and renders rows as CSV
 * with correct quoting.
 *
 * The keyword check is a usability guard, not the security boundary. The security boundary is the
 * `SET TRANSACTION READ ONLY` on the agent connection (postgres.ts's withUserScope), which makes
 * Postgres itself reject a write no matter what this parser thinks. Over-rejecting is safe;
 * under-rejecting would still hit the transaction's refusal.
 *
 * @api-declaration
 * MAX_ANALYSIS_ROWS — the row cap.
 * MAX_DATASET_BYTES — the CSV byte cap.
 * assertReadOnlyQuery(statement) — throws a model-readable error when the statement is not a read.
 * boundReadOnlyQuery(statement) — the statement wrapped in a LIMIT envelope.
 * rowsToCsv(rows) — { csv, columns, rowCount, truncated }.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const MAX_ANALYSIS_ROWS = 5_000;
export const MAX_DATASET_BYTES = 2 * 1024 * 1024;

const QUERY_KEYWORDS = new Set(['select', 'with', 'values']);

export function firstSqlKeyword(statement: string): string | undefined {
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

export function assertReadOnlyQuery(statement: string): void {
  const trimmed = statement.trim();
  if (!trimmed) throw new Error('sql is required and must be a non-empty SELECT or WITH statement');
  if (trimmed.length > 100_000) throw new Error('sql exceeds 100000 characters');
  const keyword = firstSqlKeyword(trimmed);
  if (!keyword || !QUERY_KEYWORDS.has(keyword)) {
    throw new Error(
      `analyze only runs read-only queries (SELECT, WITH, or VALUES); got "${keyword ?? 'unknown'}". Use run_sql for anything else.`,
    );
  }
}

/** A trailing semicolon would make the wrapped statement invalid (`select * from (select 1;) …`),
 *  and a second statement is rejected by the extended protocol before it runs. */
export function boundReadOnlyQuery(statement: string): string {
  const trimmed = statement.trim().replace(/;+\s*$/, '');
  // Newlines around the statement keep a trailing `-- comment` from swallowing the closing
  // parenthesis; the wrapper is still one statement, so the extended protocol's one-statement
  // rule is unaffected.
  return `select * from (\n${trimmed}\n) as analysis_source limit ${MAX_ANALYSIS_ROWS + 1}`;
}

function renderCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function quoteCsv(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

export interface CsvResult {
  csv: string;
  columns: string[];
  rowCount: number;
  truncated: boolean;
}

/** Column order follows the first row's key order. A zero-row result has no columns and an empty
 *  body — the model sees that as an empty dataset rather than an invented schema. */
export function rowsToCsv(rows: Array<Record<string, unknown>>): CsvResult {
  if (rows.length === 0) {
    return { csv: '', columns: [], rowCount: 0, truncated: false };
  }

  const columns = Object.keys(rows[0]!);
  const lines = [columns.map(quoteCsv).join(',')];
  let bytes = lines[0]!.length + 1;
  let written = 0;

  for (const row of rows) {
    const line = columns.map((column) => quoteCsv(renderCell(row[column]))).join(',');
    if (bytes + line.length + 1 > MAX_DATASET_BYTES) break;
    lines.push(line);
    bytes += line.length + 1;
    written++;
  }

  return {
    csv: lines.join('\n'),
    columns,
    rowCount: written,
    truncated: written < rows.length,
  };
}
