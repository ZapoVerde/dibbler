/**
 * @file orchestrator/src/io/llm/providerError.ts
 * @stamp 2026-11-08
 * @architectural-role Pure Function — typed provider HTTP failure classification
 * @description
 * The adapters used to throw a plain Error with the status baked into the message, which made
 * "out of quota" indistinguishable from "the model id is wrong" without string-matching every
 * call site. This is the one place that decides whether a provider failure is worth failing over:
 *
 * - Capacity/auth/billing (401/402/403/408/425/429/5xx, or a quota/billing phrase in the body) is
 *   breakable — a circuit breaker should open and the gate should try the configured fallback.
 * - A request-shape failure (400/404/409/422 without a quota phrase) is not: the same body would
 *   fail on the fallback too, so surfacing it is more honest than hiding a config error behind a
 *   second call.
 * - A user abort is never breakable. The Stop button must not silently re-run the turn elsewhere.
 *
 * Quota recognition is deliberately a phrase match rather than a status-only rule: Gemini's
 * OpenAI-compatible shim has surfaced quota exhaustion as 400 and 403 as well as 429.
 *
 * @api-declaration
 * ProviderError — { status, provider, detail }
 * isProviderError(err), isQuotaExhausted(err), isBreakableProviderError(err)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|billing|insufficient|exceeded your current|out of credits/i;

export class ProviderError extends Error {
  readonly status: number;
  readonly provider: string;
  readonly detail: string;

  constructor(message: string, options: { status: number; provider: string; detail?: string }) {
    super(message);
    this.name = 'ProviderError';
    this.status = options.status;
    this.provider = options.provider;
    this.detail = options.detail ?? '';
  }
}

export function isProviderError(value: unknown): value is ProviderError {
  return value instanceof ProviderError;
}

export function isQuotaExhausted(value: unknown): boolean {
  if (!(value instanceof ProviderError)) return false;
  return QUOTA_RE.test(`${value.message} ${value.detail}`);
}

function isAbort(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { name?: unknown; code?: unknown; message?: unknown };
  return (
    candidate.name === 'AbortError'
    || candidate.code === 'ABORT_ERR'
    || (typeof candidate.message === 'string' && /aborted|aborterror/i.test(candidate.message))
  );
}

export function isBreakableProviderError(value: unknown): boolean {
  if (isAbort(value)) return false;
  if (value instanceof ProviderError) {
    if (isQuotaExhausted(value)) return true;
    const s = value.status;
    return s === 401 || s === 402 || s === 403 || s === 408 || s === 425 || s === 429 || s >= 500;
  }
  // A transport failure (DNS, reset socket, timeout) is not a request-shape problem and is worth
  // trying the fallback for. An adapter's own malformed-payload error lands here too; if it is a
  // bb bug the fallback fails the same way and the error still surfaces, just from the second call.
  return true;
}
