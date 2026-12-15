/**
 * @file orchestrator/src/util/recoveryDiff.ts
 * @stamp 2026-10-18
 * @architectural-role Pure Function — classify checkpoint-vs-live row differences
 * @description
 * The evidence half of the operator-reviewed restore helper (docs/agent-sql.md D.11). Given the
 * rows a checkpoint held for one table and the rows live now, it classifies each keyed row as
 * changed / missing-in-live / created-after-checkpoint. It does NOT decide what is safe to
 * restore: every difference is marked `conflict: true`, because a checkpoint is a whole-database
 * snapshot and a difference may be a legitimate later edit just as easily as the audited damage.
 * The operator resolves that in review; nothing here is applied.
 *
 * Deliberately pure and IO-free so it is unit-testable in the local verify chain, while the
 * docker/psql/age orchestration lives in the host-side helper (the deployment's recovery helper).
 *
 * @api-declaration
 * classifyRowDiff(checkpointRows, liveRows, pkColumns) — RowDiff[] for keys that differ; unchanged
 *   rows are omitted. Throws if pkColumns is empty (callers must report "cannot key rows" instead)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type RowDiffStatus = 'changed' | 'missing_in_live' | 'created_after_checkpoint';

export interface RowDiff {
  key: Record<string, unknown>;
  status: RowDiffStatus;
  /** The checkpoint's row for this key, or null when the key exists only in live. */
  checkpoint: Record<string, unknown> | null;
  /** The live row for this key, or null when the key exists only in the checkpoint. */
  live: Record<string, unknown> | null;
  /** Non-key columns whose values differ (only for `changed`). */
  changedColumns: string[];
  /** A suggestion for the operator only — never applied automatically. */
  suggestedAction: 'review' | 'reinsert' | 'keep';
  /** Always true: every difference needs human judgement before it is touched. */
  conflict: boolean;
}

function keyString(row: Record<string, unknown>, pkColumns: string[]): string {
  return JSON.stringify(pkColumns.map((column) => row[column] ?? null));
}

export function classifyRowDiff(
  checkpointRows: Array<Record<string, unknown>>,
  liveRows: Array<Record<string, unknown>>,
  pkColumns: string[],
): RowDiff[] {
  if (pkColumns.length === 0) throw new Error('pkColumns is required to classify rows');

  const checkpointByKey = new Map(checkpointRows.map((row) => [keyString(row, pkColumns), row]));
  const liveByKey = new Map(liveRows.map((row) => [keyString(row, pkColumns), row]));
  const keys = [...new Set([...checkpointByKey.keys(), ...liveByKey.keys()])].sort();

  const diffs: RowDiff[] = [];
  for (const key of keys) {
    const checkpoint = checkpointByKey.get(key) ?? null;
    const live = liveByKey.get(key) ?? null;
    const keyValues = JSON.parse(key) as unknown[];
    const keyObject = Object.fromEntries(pkColumns.map((column, index) => [column, keyValues[index]]));

    if (checkpoint && live) {
      const columns = [...new Set([...Object.keys(checkpoint), ...Object.keys(live)])].filter(
        (column) => !pkColumns.includes(column),
      );
      const changedColumns = columns.filter(
        (column) => JSON.stringify(checkpoint[column] ?? null) !== JSON.stringify(live[column] ?? null),
      );
      if (changedColumns.length > 0) {
        diffs.push({
          key: keyObject,
          status: 'changed',
          checkpoint,
          live,
          changedColumns,
          suggestedAction: 'review',
          conflict: true,
        });
      }
    } else if (checkpoint && !live) {
      diffs.push({
        key: keyObject,
        status: 'missing_in_live',
        checkpoint,
        live: null,
        changedColumns: [],
        suggestedAction: 'reinsert',
        conflict: true,
      });
    } else if (!checkpoint && live) {
      diffs.push({
        key: keyObject,
        status: 'created_after_checkpoint',
        checkpoint: null,
        live,
        changedColumns: [],
        suggestedAction: 'keep',
        conflict: true,
      });
    }
  }
  return diffs;
}
