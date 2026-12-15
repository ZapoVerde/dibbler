/**
 * @file orchestrator/src/io/providerLimits/read.ts
 * @stamp 2026-11-26
 * @architectural-role IO Wrapper — asks each provider what it thinks is left
 * @description
 * The one module on the Limits page that reaches the network. It resolves each provider's key from
 * the same encrypted store the LLM itself uses, so a key pasted in Settings → Credentials is what
 * this reads — there is no second place to configure it, and nothing here can be stale in a way the
 * chat is not.
 *
 * Three rules shape it:
 *
 *   **One provider's failure is one card.** Every fetch is independent and every parser returns a
 *   reason instead of throwing, so an expired DeepSeek key shows as an error on DeepSeek's card
 *   while OpenCode Go's numbers still render.
 *
 *   **No provider is omitted.** A provider with no saved key is `missing`; one with no usage API is
 *   `unsupported` with a reason. A page that quietly showed two of six providers would be read as
 *   "the others are fine", which is precisely the wrong inference.
 *
 *   **No secret leaves this module.** Nothing logs a body or an error that could echo a key; a
 *   reason names the provider and the HTTP status, never a value. A provider's reason strings are
 *   the only strings that travel to the page.
 *
 * What the upstreams report is account-wide. This deployment's own share is localSpend.ts, kept
 * separate because conflating the two is what makes a usage page quietly wrong when the same key is
 * used outside Dibbler.
 *
 * @api-declaration
 *   readProviderLimits(deps) — every provider's limits, assessed, plus its local spend
 *   CREDENTIAL_BY_PROVIDER — which saved key each provider's reading uses
 *   LIMITS_READING_CREDENTIALS — the names whose rotation should invalidate a cached reading
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads via localSpend.ts, outbound HTTP)
 *     state_ownership: []
 *     external_io:     [Postgres, the providers' own APIs]
 */

import { retryOnFailure } from '../httpRetry.js';
import type { PostgresClient } from '../postgres.js';
import type { ProviderCredentialStore } from '../providerCredentials.js';
import { assessLimits, projectWindow } from './assess.js';
import { readLocalSpend } from './localSpend.js';
import { parseDeepSeekBalance, parseGoWindows, parseOpenRouterKey } from './parse.js';
import {
  LIMIT_PROVIDER_IDS,
  type LimitProviderId,
  type LocalSpend,
  type ProviderLimit,
  type ProviderLimitsReport,
} from './types.js';

/** Long enough that opening the page twice does not re-hit four upstreams, short enough that a
 *  five-hour window's figure is not visibly stale while somebody watches it. */
export const LIMITS_CACHE_MS = 60_000;

const REQUEST_TIMEOUT_MS = 8_000;

const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/** The credential each provider's limits are read with. The three that share a credential with the
 *  LLM do so on purpose: one key, one place, no drift. */
export const CREDENTIAL_BY_PROVIDER: Partial<Record<LimitProviderId, string>> = {
  'opencode-go': 'opencode_go_api_key',
  deepseek: 'deepseek_api_key',
  openrouter: 'openrouter_api_key',
};

/** The credential names the limits report reads, so the admin credential write can tell whether a
 *  rotation should drop the cached reading. Derived from the map above rather than restated. */
export const LIMITS_READING_CREDENTIALS: ReadonlySet<string> = new Set(
  Object.values(CREDENTIAL_BY_PROVIDER).filter((name): name is string => typeof name === 'string'),
);

/** Providers with no key-readable usage endpoint. The reason is the answer to "why is this card
 *  empty?", which is the only useful thing this page can say about them. */
const UNSUPPORTED: Partial<Record<LimitProviderId, string>> = {
  gemini: 'Google publishes no balance or plan-usage endpoint for an API key',
  voyage: 'Voyage reports usage only in its dashboard, not to an API key',
  openai: 'OpenAI reports organization cost only to a separate admin key, which Dibbler does not store',
  opendesign: 'OpenDesign reports plan usage only to a signed-in console session, not an API key',
};

const LABELS: Record<LimitProviderId, string> = {
  'opencode-go': 'OpenCode Go',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  voyage: 'Voyage',
  openai: 'OpenAI',
  opendesign: 'OpenDesign Go',
};

export interface ReadProviderLimitsDeps {
  db: PostgresClient;
  credentials: ProviderCredentialStore;
  /** Injectable for verification, so the parsers and the assessment run against a fixed clock. */
  now?: Date;
  /** Injectable for verification, so no test reaches the internet. */
  fetchImpl?: typeof fetch;
}

/** One fetch, normalised: the parsed body on 2xx, a stated reason on anything else. A transient
 *  network failure gets the same one retry the rest of the codebase's outbound calls get. */
async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: string }> {
  let response: Response;
  try {
    response = await retryOnFailure(`limits fetch to ${new URL(url).host}`, () =>
      fetchImpl(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  } catch (err) {
    const name = (err as { name?: unknown })?.name;
    return {
      ok: false,
      reason:
        name === 'TimeoutError' || name === 'AbortError'
          ? 'the provider did not answer in time'
          : 'the provider could not be reached',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      reason:
        response.status === 401 || response.status === 403
          ? 'the saved key was rejected by the provider'
          : `the provider answered HTTP ${response.status}`,
    };
  }
  return { ok: true, body: await response.json().catch(() => null) };
}

/** What one provider's card starts as, before it is asked anything. */
function blank(id: LimitProviderId, local: LocalSpend | null): ProviderLimit {
  return {
    id,
    label: LABELS[id],
    state: 'ok',
    plan: null,
    windows: [],
    balance: null,
    spend: null,
    cap: null,
    assessment: { level: 'unknown', windowId: null, projectedPercent: null, runwayDays: null },
    local,
    reason: null,
  };
}

export async function readProviderLimits(deps: ReadProviderLimitsDeps): Promise<ProviderLimitsReport> {
  const now = deps.now ?? new Date();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const local = await readLocalSpend(deps.db);

  const providers = await Promise.all(
    LIMIT_PROVIDER_IDS.map((id): Promise<ProviderLimit> => readOne(id, deps, fetchImpl, now, local.get(id) ?? null)),
  );

  return {
    generatedAt: now.toISOString(),
    cacheSeconds: Math.round(LIMITS_CACHE_MS / 1000),
    providers,
  };
}

async function readOne(
  id: LimitProviderId,
  deps: ReadProviderLimitsDeps,
  fetchImpl: typeof fetch,
  now: Date,
  local: LocalSpend | null,
): Promise<ProviderLimit> {
  const base = blank(id, local);

  const unsupported = UNSUPPORTED[id];
  if (unsupported !== undefined) return { ...base, state: 'unsupported', reason: unsupported };

  const credentialName = CREDENTIAL_BY_PROVIDER[id];
  if (credentialName === undefined) {
    return { ...base, state: 'unsupported', reason: 'no limits API is known for this provider' };
  }

  const token = await deps.credentials.resolve(credentialName, undefined);
  if (!token) {
    return { ...base, state: 'missing', reason: `no ${LABELS[id]} key is saved — add it in Settings → Credentials` };
  }

  if (id === 'opencode-go') {
    const result = await getJson(fetchImpl, OPENCODE_USAGE_URL, token);
    if (!result.ok) return { ...base, state: 'error', reason: result.reason };
    const parsed = parseGoWindows(result.body);
    if (!parsed.ok) return { ...base, state: 'error', reason: parsed.reason };
    const windows = parsed.value.map((window) => ({ ...window, projection: projectWindow(window, now) }));
    return {
      ...base,
      plan: 'Go',
      windows,
      assessment: assessLimits({ windows, balance: null, cap: null, spend: null, local, now }),
    };
  }

  if (id === 'deepseek') {
    const result = await getJson(fetchImpl, DEEPSEEK_BALANCE_URL, token);
    if (!result.ok) return { ...base, state: 'error', reason: result.reason };
    const parsed = parseDeepSeekBalance(result.body);
    if (!parsed.ok) return { ...base, state: 'error', reason: parsed.reason };
    return {
      ...base,
      balance: parsed.value,
      assessment: assessLimits({ windows: [], balance: parsed.value, cap: null, spend: null, local, now }),
    };
  }

  const result = await getJson(fetchImpl, OPENROUTER_KEY_URL, token);
  if (!result.ok) return { ...base, state: 'error', reason: result.reason };
  const parsed = parseOpenRouterKey(result.body);
  if (!parsed.ok) return { ...base, state: 'error', reason: parsed.reason };
  return {
    ...base,
    spend: parsed.value.spend,
    cap: parsed.value.cap,
    assessment: assessLimits({
      windows: [],
      balance: null,
      cap: parsed.value.cap,
      spend: parsed.value.spend,
      local,
      now,
    }),
  };
}
