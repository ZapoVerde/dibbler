/**
 * @file orchestrator/src/io/providerLimits/cache.ts
 * @stamp 2026-11-26
 * @architectural-role Stateful Owner — the process-wide reading of every provider's limits
 * @description
 * One cached ProviderLimitsReport for the whole process, plus the in-flight read that fills it. This
 * is the module that owns that memory; the route (server/providerLimitsServer.ts) decides when to ask
 * and the reader (read.ts) decides how to answer.
 *
 * Keyed by nothing on purpose. The figures are account-wide — one key per deployment, not one per
 * member — so a second caller within the window gets the first caller's reading. The alternative is
 * four upstream requests per page load per member, and there is nothing per-caller to key on anyway.
 *
 * Two distinct answers come out of here, and confusing them is the bug this file exists to prevent:
 *
 *   providerLimitsReport(deps)   fresh within the window, or a new read. Throws if the read throws.
 *   lastProviderLimitsReport()   whatever was last good, however old. The route answers with this
 *                                when a fresh read fails, so a provider outage does not hide the
 *                                cards that did work. The report carries its own `generatedAt`, so
 *                                it is never presented as live.
 *
 * resetProviderLimitsCache() is the third: the admin credential write calls it when a key that this
 * report reads is rotated, because "up to a minute of the old key's answer" is exactly the minute
 * somebody would be looking at the page to confirm the new key works.
 *
 * @api-declaration
 * providerLimitsReport(deps) — the cached report inside the window, else a fresh read; joins an
 *   in-flight read rather than starting a second
 * lastProviderLimitsReport() — the last good report whatever its age, or null
 * resetProviderLimitsCache() — drop both, so the next caller reads fresh
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns module state; delegates the read to read.ts)
 *     state_ownership: [the cached ProviderLimitsReport and the in-flight read sharing it]
 *     external_io:     []
 */

import { LIMITS_CACHE_MS, readProviderLimits, type ReadProviderLimitsDeps } from './read.js';
import type { ProviderLimitsReport } from './types.js';

let cached: { at: number; report: ProviderLimitsReport } | null = null;
let inflight: Promise<ProviderLimitsReport> | null = null;

export function resetProviderLimitsCache(): void {
  cached = null;
  inflight = null;
}

export async function providerLimitsReport(deps: ReadProviderLimitsDeps): Promise<ProviderLimitsReport> {
  if (cached !== null && Date.now() - cached.at < LIMITS_CACHE_MS) return cached.report;
  if (inflight !== null) return inflight;

  inflight = (async () => {
    const next = await readProviderLimits(deps);
    cached = { at: Date.now(), report: next };
    return next;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

export function lastProviderLimitsReport(): ProviderLimitsReport | null {
  return cached?.report ?? null;
}
