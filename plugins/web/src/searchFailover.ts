/**
 * @file plugins/web/src/searchFailover.ts
 * @stamp 2026-11-25
 * @architectural-role Stateful Owner — the ordered search providers and their cooldowns
 * @description
 * With one provider, "the search failed" was a complete answer. With several, the honest behaviour
 * is the one every search API expects you to implement: when a provider answers 429, stop asking it
 * for a while and try the next one, so an install search does not fail because one free tier's
 * hourly window closed.
 *
 * This is deliberately much smaller than io/llm/llmBreaker.ts, and for a stated reason: an LLM
 * breaker's cost of being wrong is a wasted or a lost turn, so it doubles cooldowns and half-opens
 * a probe. A search is idempotent metadata about the web; a fixed cooldown and a straight fall
 * through is enough, and a more elaborate state machine here would be inventing policy nobody
 * asked for. When every provider is cooling down the error names them all, which is more useful
 * than a bare 429.
 *
 * The cooldown is in-memory and per-process, like the LLM breaker: a restart clears it, which is the
 * right cost for a free-tier window that is about to reopen anyway.
 *
 * The `provider` stamp on a result is set here, not by an adapter, so a caller can always tell which
 * row actually answered — the same rule deep_research follows for its grounding fallback.
 *
 * @api-declaration
 * createSearchFailover(providers) -> { search(query, count?, preferredId?) }
 * SEARCH_COOLDOWN_MS — how long a rate-limited provider is skipped
 * __resetSearchCooldownsForTests()
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns the cooldown map; delegates to the providers' network calls)
 *     state_ownership: [the provider id -> cooldown-until map]
 *     external_io:     [whatever the providers do]
 */

import { log } from '@dibbler/orchestrator/logger';
import { isQuotaExhausted, isProviderError } from '@dibbler/orchestrator/provider-error';
import type { SearchProvider, SearchResults } from './searchProvider.js';

/** A rate-limited provider waits out its Retry-After, or this long when it did not say. */
export const SEARCH_COOLDOWN_MS = 60_000;

const cooldowns = new Map<string, number>();

export interface SearchFailover {
  /** Runs the providers in order, skipping any cooling down, and returns the first answer along
   *  with the id of the provider that supplied it. Throws only when nothing could answer. */
  search(query: string, count?: number): Promise<SearchResults>;
}

function isRateLimited(err: unknown): boolean {
  // A 429 from any provider is a cooldown; a quota phrase in a 4xx body is the same fact said
  // differently by different vendors. Everything else (bad key, malformed query, network) is not
  // retried on a sibling provider, because the sibling would fail the same way and the real error
  // would be hidden behind the second failure.
  if (isQuotaExhausted(err)) return true;
  return isProviderError(err) ? err.status === 429 : false;
}

export function createSearchFailover(providers: readonly SearchProvider[]): SearchFailover {
  if (providers.length === 0) {
    throw new Error('createSearchFailover requires at least one provider');
  }

  return {
    async search(query, count) {
      const now = Date.now();
      const tried: string[] = [];

      for (const provider of providers) {
        const until = cooldowns.get(provider.id) ?? 0;
        if (until > now) {
          log.info(`search: skipping "${provider.id}" for ${Math.ceil((until - now) / 1000)}s — cooling down after a rate limit`);
          continue;
        }
        tried.push(provider.id);
        try {
          const results = await provider.search(query, count);
          cooldowns.delete(provider.id);
          return { provider: provider.id, results };
        } catch (err) {
          if (!isRateLimited(err)) throw err;
          cooldowns.set(provider.id, Date.now() + SEARCH_COOLDOWN_MS);
          log.warn(`search: "${provider.id}" rate limited — cooling down ${SEARCH_COOLDOWN_MS / 1000}s and trying the next provider`, err);
        }
      }

      const cooling = providers.map((p) => p.id).filter((id) => (cooldowns.get(id) ?? 0) > Date.now());
      if (cooling.length === providers.length) {
        throw new Error(
          `every search provider is rate limited (${cooling.join(', ')}) — try again in a minute`,
        );
      }
      throw new Error(`search failed on every provider tried (${tried.join(', ') || 'none available'})`);
    },
  };
}

export function __resetSearchCooldownsForTests(): void {
  cooldowns.clear();
}
