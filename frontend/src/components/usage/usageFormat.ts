/**
 * @file frontend/src/components/usage/usageFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — the display formatters for the usage report
 * @description
 * Every number and label the usage report puts on screen passes through here: plain and compact
 * counts, dollar costs, percentages of a total, the token buckets a bar chart draws, the labels
 * and descriptions for the three usage kinds, and timestamps. It owns no data and fetches
 * nothing; each function takes a stored value and returns the string or shape the UI renders. The
 * Intl formatters are built once at module scope and reused, which is a caching detail, not state.
 *
 * The non-obvious rules are all about not lying with a formatted number. Costs under a dollar keep
 * four decimals because a single chat call is routinely well under a cent and "$0.00" would read
 * as free. tokenBuckets subtracts cached input and cache writes from the prompt total (prompt
 * tokens already include them) and reasoning from completion (it is a subset for OpenAI-shaped
 * usage), and every value is clamped at zero so an inconsistent provider response produces a
 * smaller bar rather than a negative one. A missing total or an unparseable timestamp becomes an
 * em dash instead of NaN.
 *
 * @api-declaration
 * formatCount(value) — locale-grouped number with no fraction digits
 * formatCompact(value) — compact notation (e.g. 1.2K), one decimal at most
 * formatUsd(value) — dollar string; 4 decimals under $1, 2 at or above
 * formatPercent(value, total) — rounded percentage, or — when total is not positive
 * tokenBuckets(totals) — { input, cached, cacheWrite, output, reasoning }, each clamped at zero
 * kindLabel(kind) — short display name for a usage kind
 * kindDescription(kind) — the one-line explanation shown for that kind
 * formatDateTime(iso, timezone?) — day, month, hour and minute, or — on an invalid date
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { UsageKind, UsageTotals } from '../../api/types';

const countFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const compactFormatter = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});

export function formatCount(value: number): string {
  return countFormatter.format(value);
}

export function formatCompact(value: number): string {
  return compactFormatter.format(value);
}

/** Provider-reported cost. Sub-dollar amounts keep enough decimals to stay meaningful — a single
 *  chat call is often well under a cent, and "$0.00" would read as free. */
export function formatUsd(value: number): string {
  if (value === 0) return '$0.00';
  if (Math.abs(value) < 1) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function formatPercent(value: number, total: number): string {
  if (total <= 0) return '—';
  return `${Math.round((value / total) * 100)}%`;
}

/** Split the stored totals into the buckets a person actually reasons about. Prompt tokens are
 *  total input, so cached input and cache writes are subtracted back out to avoid counting them
 *  twice. Reasoning is a subset of completion for OpenAI-shaped usage, so visible output is the
 *  remainder. Every clamp is deliberate: an inconsistent provider response should produce a
 *  smaller bar, never a negative one. */
export function tokenBuckets(totals: UsageTotals): {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
} {
  const cached = Math.max(0, totals.cachedInputTokens);
  const cacheWrite = Math.max(0, totals.cacheWriteTokens);
  const input = Math.max(0, totals.promptTokens - cached - cacheWrite);
  const reasoning = Math.max(0, totals.reasoningTokens);
  const output = Math.max(0, totals.completionTokens - reasoning);
  return { input, cached, cacheWrite, output, reasoning };
}

export function kindLabel(kind: UsageKind): string {
  if (kind === 'chat') return 'Chat';
  if (kind === 'agent_routine') return 'Agent routines';
  return 'System';
}

export function kindDescription(kind: UsageKind): string {
  if (kind === 'chat') {
    return 'Live conversations, including tool rounds and the classification calls a chat tool makes inside its turn.';
  }
  if (kind === 'agent_routine') {
    return 'Unattended scheduled routines that wake the reasoning loop in a linked chat.';
  }
  return 'Standalone calls with no conversation behind them: vision, auto-titles, email classification, memory, and Decision Models over an LLM connection.';
}

export function formatDateTime(iso: string, timezone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    ...(timezone ? { timeZone: timezone } : {}),
  });
}
