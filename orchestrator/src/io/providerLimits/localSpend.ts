/**
 * @file orchestrator/src/io/providerLimits/localSpend.ts
 * @stamp 2026-11-26
 * @architectural-role IO Wrapper — this deployment's own spend, per provider
 * @description
 * The one figure on the Limits page that is attributable to Dibbler rather than to the account.
 * Everything the providers report is account-wide: the same OpenCode Go key used anywhere else moves
 * the same percent. This is what Dibbler itself recorded, over a fixed lookback.
 *
 * Joined through `llm_connections.kind` rather than a connection's display name, because a name is a
 * person's label ("OC Go DS Flash") and can be renamed at any moment — the kind is what says which
 * provider actually billed. `connection_id` is snapshotted on every llm_calls row and deliberately
 * not an FK (0078), so this is a left join: a row whose connection was deleted groups under
 * `unknown` and is skipped by `parseLocalSpend`, which is the honest outcome, because the provider is
 * not guessable from what remains.
 *
 * Only shared-credential kinds are mapped. An `openai-compatible` row's spend belongs to whoever
 * operates that endpoint and cannot be attributed to a provider whose limits this page knows how to
 * read, so counting it under a guess would overstate a real limit.
 *
 * Cost is what the provider reported, never a price table applied afterwards (0078's rule). DeepSeek
 * sends no per-call cost, so its local figure is $0 with a real call count — and assess.ts reads
 * that as "no runway is computable" rather than as "free".
 *
 * @api-declaration
 *   readLocalSpend(db) — LocalSpend per provider over LOOKBACK_DAYS
 *   parseLocalSpend(rows) — the pure mapping, exported so it is assertion-able without a database
 *   LOOKBACK_DAYS — the window every local figure is averaged over
 *
 * @contract
 *   assertions:
 *     purity:          readLocalSpend is impure (Postgres); parseLocalSpend is pure
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from '../logger.js';
import type { PostgresClient } from '../postgres.js';
import type { LimitProviderId, LocalSpend } from './types.js';

/** Thirty days: long enough that a quiet week does not look like a shutdown, short enough that a
 *  plan change a month ago does not dominate the average. */
export const LOOKBACK_DAYS = 30;

/** The map from a stored connection kind to the provider this page keys on. */
const KIND_TO_PROVIDER: Record<string, LimitProviderId> = {
  'opencode-go': 'opencode-go',
  deepseek: 'deepseek',
  openrouter: 'openrouter',
  gemini: 'gemini',
};

/** A fallback for connections stored as plain `openai-compatible` because they were created before
 *  the shared-credential kinds existed, or because the deployment typed the endpoint in by hand: the
 *  base URL's host says which provider it is, explicitly. Without this an OpenRouter row saved as
 *  openai-compatible would show "no calls from Dibbler" beside a spend history it definitely
 *  produced — the kind of quiet lie this page exists to avoid.
 *
 *  Only hosts whose accounting this page understands are here. A generic endpoint
 *  (`api.deepseek.com` is not generic, but `localhost:11434` is) simply stays unattributed. */
const HOST_TO_PROVIDER: Record<string, LimitProviderId> = {
  'opencode.ai': 'opencode-go',
  'api.deepseek.com': 'deepseek',
  'openrouter.ai': 'openrouter',
  'generativelanguage.googleapis.com': 'gemini',
};

/** Which provider a connection belongs to: its kind first, then its base URL's host. Exported so
 *  the mapping is assertion-able without a database. */
export function providerForKey(kind: string | null, baseUrl: string | null): LimitProviderId | undefined {
  if (kind !== null) {
    const byKind = KIND_TO_PROVIDER[kind];
    if (byKind !== undefined) return byKind;
  }
  if (baseUrl !== null) {
    try {
      return HOST_TO_PROVIDER[new URL(baseUrl).hostname];
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface LocalSpendRow {
  provider_key: string;
  base_url: string | null;
  calls: string;
  cost_usd: string;
}

export function parseLocalSpend(rows: readonly LocalSpendRow[]): Map<LimitProviderId, LocalSpend> {
  const byProvider = new Map<LimitProviderId, LocalSpend>();
  for (const row of rows) {
    const provider = providerForKey(row.provider_key === 'unknown' ? null : row.provider_key, row.base_url);
    if (provider === undefined) continue;
    const calls = Number(row.calls);
    const costUsd = Number(row.cost_usd);
    if (!Number.isFinite(calls) || !Number.isFinite(costUsd)) continue;
    // More than one connection can map to one provider (an old row and a current one, or a kind and
    // a base URL), so totals accumulate rather than the last row winning.
    const existing = byProvider.get(provider);
    const totalCalls = calls + (existing?.calls ?? 0);
    const totalCost = costUsd + (existing?.costUsd ?? 0);
    byProvider.set(provider, {
      calls: totalCalls,
      costUsd: round6(totalCost),
      dailyUsd: round6(totalCost / LOOKBACK_DAYS),
      lookbackDays: LOOKBACK_DAYS,
    });
  }
  return byProvider;
}

/**
 * This deployment's own spend per provider over the lookback.
 *
 * Joined through `llm_connections.kind` and, as a fallback, the row's recorded `base_url`. The kind
 * is what says which provider billed; the base URL catches a connection saved as plain
 * `openai-compatible` that is nonetheless a known provider's endpoint (localSpend.ts's
 * HOST_TO_PROVIDER explains why that matters). `connection_id` is snapshotted on every llm_calls row
 * and deliberately not an FK (0078), so this is a left join: a row whose connection was deleted
 * groups under `unknown` with a null base URL and is skipped, which is the honest outcome — the
 * provider is not guessable from what remains.
 */
export async function readLocalSpend(db: PostgresClient): Promise<Map<LimitProviderId, LocalSpend>> {
  try {
    const rows = await db.withSystemScope((session) =>
      session.query<LocalSpendRow>(
        `select coalesce(c.kind, 'unknown') as provider_key,
                c.base_url,
                count(*)::text as calls,
                coalesce(sum(l.cost_usd), 0)::text as cost_usd
           from llm_calls l
           left join llm_connections c on c.id = l.connection_id
          where l.created_at > now() - make_interval(days => $1)
          group by 1, 2`,
        [LOOKBACK_DAYS],
      ),
    );
    return parseLocalSpend(rows);
  } catch (err) {
    log.warn('could not read local spend for the limits report', err);
    return new Map();
  }
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
