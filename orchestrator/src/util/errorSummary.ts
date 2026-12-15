/**
 * @file orchestrator/src/util/errorSummary.ts
 * @stamp 2026-10-18
 * @architectural-role Pure Function — one-line, cause-inclusive summary of a thrown value
 * @description
 * Node's built-in fetch (undici) throws a bare `TypeError: fetch failed` and hangs the real reason
 * off `.cause` (a DNS `EAI_AGAIN`, a `socket hang up`/ECONNRESET, a TLS failure), occasionally
 * nested one level deeper. io/logger.ts's own formatting only ever printed the outer stack, so a
 * log line read "fetch failed" with no way to tell a DNS outage from a stale keep-alive socket —
 * and those two have completely different remedies, so the distinction is the entire reason to log
 * the failure at all. This walks the cause chain (bounded, cycle-guarded) and flattens it into one
 * greppable string, e.g.:
 *
 *   TypeError: fetch failed <- Error: getaddrinfo EAI_AGAIN api.notion.com (EAI_AGAIN)
 *
 * Never throws — logging must not be the thing that takes the process down — so a non-Error throw
 * (a string, an object) degrades to String()/JSON rather than failing.
 *
 * @api-declaration
 * summarizeError(err, maxDepth = 3) — cause-inclusive one-line summary; never throws
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const CAUSE_ARROW = ' <- ';

function describeOne(value: unknown): string {
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code;
    const codeSuffix = typeof code === 'string' && code.length > 0 ? ` (${code})` : '';
    return `${value.name}: ${value.message}${codeSuffix}`;
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function summarizeError(err: unknown, maxDepth = 3): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;

  for (let depth = 0; depth <= maxDepth; depth++) {
    if (current === undefined || current === null) break;
    if (seen.has(current)) {
      parts.push('(cyclic cause)');
      break;
    }
    seen.add(current);

    parts.push(describeOne(current));
    current = (current as { cause?: unknown }).cause;
  }

  if (parts.length === 0) return String(err);
  return parts.join(CAUSE_ARROW);
}
