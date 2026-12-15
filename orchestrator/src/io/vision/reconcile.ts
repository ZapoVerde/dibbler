/**
 * @file orchestrator/src/io/vision/reconcile.ts
 * @stamp 2026-10-30
 * @architectural-role Pure Function — balance check
 * @description
 * The only verification this pipeline has, and deliberately the only one: a receipt prints its own
 * total, so the harness can sum the model's lines and compare. That check caught every real error
 * measured during development (a duplicated-SKU digit read applied twice, a $30 single-line
 * misread) while every "smarter" check proposed earlier either missed them or fired on legitimate
 * data:
 *
 *   - asking the model to compute the difference  -> it returned 0.00 against lines that summed
 *     2.71 short, i.e. it reported the expected answer instead of the computed one
 *   - flagging a code that appears twice with different amounts -> missed the real failure (both
 *     copies carried the same wrong value) and fired on two legitimate weighed items whose prices
 *     naturally differ
 *
 * So: arithmetic here, judgement nowhere. A mismatch does not try to name the culprit. It raises a
 * flag with the amount and the line table attached; the ID# column is what a human uses to narrow
 * it down offline, over weeks, by diffing re-reads of the same receipt.
 *
 * @api-declaration
 * reconcile(lines, printedTotal) — { computedSum, difference, status, roundingTolerance }
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type BalanceStatus = 'ok' | 'flagged' | 'unverified';

export interface ReconcileResult {
  computedSum: number;
  /** printedTotal - computedSum. Null when there is no printed total to compare against. */
  difference: number | null;
  status: BalanceStatus;
  /** Amounts were missing on at least one line, so the sum is a lower bound, not a balance. */
  incomplete: boolean;
}

/**
 * A cent of slack. Receipts round each line independently to 2dp, so a 30-line receipt can drift
 * by a cent or two purely from rounding and still be correct. Anything at or beyond 0.01 is a real
 * discrepancy worth flagging, which is exactly what the observed failures (1.91, 2.00, 2.71) were.
 */
const ROUNDING_TOLERANCE = 0.005;

export function reconcile(
  lines: ReadonlyArray<{ amount: number | null }>,
  printedTotal: number | null,
): ReconcileResult {
  const amounts = lines.map((l) => l.amount);
  const incomplete = amounts.some((a) => a === null);
  const computedSum = amounts.reduce<number>((sum, a) => (a === null ? sum : sum + a), 0);

  if (printedTotal === null) {
    return { computedSum, difference: null, status: 'unverified', incomplete };
  }

  const difference = printedTotal - computedSum;

  // An incomplete sum can't be called "ok" even if it lands under tolerance — with lines missing,
  // agreement is a coincidence, not a verification.
  const status: BalanceStatus =
    Math.abs(difference) < ROUNDING_TOLERANCE && !incomplete ? 'ok' : 'flagged';

  return { computedSum, difference, status, incomplete };
}

export { ROUNDING_TOLERANCE };
