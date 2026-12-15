/**
 * @file orchestrator/src/io/llm/llmBreaker.ts
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — per-connection LLM circuit breaker state
 * @description
 * In-memory breaker keyed by connection id (or provider name+model when a connection id is
 * absent). One orchestrator process owns it. A credential write clears it (`breakerResetAll`), which
 * gives a rotated key the fresh probe a restart used to provide; a quota wall still reopens after
 * that one probe if it has not cleared.
 *
 * Semantics:
 * - Closed (no entry): calls go through.
 * - Open (`now < openUntil`): calls skip this provider and go straight to the fallback.
 * - Half-open (`now >= openUntil`): exactly one caller is allowed to probe; others skip until the
 *   probe resolves. Success closes the breaker; failure reopens it with a doubled cooldown.
 *
 * Quota/billing failures open for much longer than ordinary capacity blips: 15 minutes doubling
 * to 6 hours, versus 1 minute doubling to 15 minutes. Probing a daily quota every minute would
 * waste calls on a wall that cannot clear, while a 429 rate-limit is often gone in seconds.
 *
 * @api-declaration
 * breakerKeyFor(provider), breakerAllows(key), breakerSuccess(key), breakerReset(key),
 * breakerFailure(key, err), breakerLastError(key), breakerResetAll()
 * __setBreakerClockForTests(fn), __resetBreakerStateForTests()
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns module-level breaker state)
 *     state_ownership: [the key -> breaker entry map, the injectable clock]
 *     external_io:     []
 */

import type { LlmProvider } from './types.js';
import { isQuotaExhausted } from './providerError.js';

interface BreakerEntry {
  failures: number;
  openUntil: number;
  probing: boolean;
  lastError: string;
}

const CAPACITY_BASE_MS = 60_000;
const CAPACITY_MAX_MS = 15 * 60_000;
const QUOTA_BASE_MS = 15 * 60_000;
const QUOTA_MAX_MS = 6 * 60 * 60_000;

const entries = new Map<string, BreakerEntry>();
let clock = (): number => Date.now();

export function breakerKeyFor(provider: LlmProvider): string {
  return provider.connectionId ?? `${provider.name}:${provider.model ?? 'unknown'}`;
}

/** True when the caller may use this provider now. Marks the single half-open probe. */
export function breakerAllows(key: string): boolean {
  const entry = entries.get(key);
  if (!entry) return true;
  if (clock() < entry.openUntil) return false;
  if (entry.probing) return false;
  entry.probing = true;
  return true;
}

export function breakerSuccess(key: string): void {
  entries.delete(key);
}

/** The provider answered (even with a request-shape error), so it is reachable: close the breaker
 *  without treating the call as a capacity failure. */
export function breakerReset(key: string): void {
  entries.delete(key);
}

export function breakerFailure(key: string, err: unknown): void {
  const entry = entries.get(key) ?? { failures: 0, openUntil: 0, probing: false, lastError: '' };
  entry.failures += 1;
  entry.probing = false;
  entry.lastError = err instanceof Error ? err.message : String(err);

  const quota = isQuotaExhausted(err);
  const base = quota ? QUOTA_BASE_MS : CAPACITY_BASE_MS;
  const max = quota ? QUOTA_MAX_MS : CAPACITY_MAX_MS;
  entry.openUntil = clock() + Math.min(base * 2 ** (entry.failures - 1), max);
  entries.set(key, entry);
}

export function breakerLastError(key: string): string | undefined {
  return entries.get(key)?.lastError;
}

/** Forget every breaker. Called after a credential write, because a restart used to be what cleared
 *  a key-change failure; a rotated key should get one fresh probe instead of waiting out a cooldown
 *  that was earned by the old value. Cheap — the map holds one entry per connection that has failed. */
export function breakerResetAll(): void {
  entries.clear();
}

/** Deterministic clock for verification. */
export function __setBreakerClockForTests(fn: () => number): void {
  clock = fn;
}

export function __resetBreakerStateForTests(): void {
  entries.clear();
}
