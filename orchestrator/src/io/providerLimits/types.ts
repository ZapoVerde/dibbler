/**
 * @file orchestrator/src/io/providerLimits/types.ts
 * @stamp 2026-11-26
 * @architectural-role Pure Function — the limits report's vocabulary
 * @description
 * The wire shape behind GET /v1/usage/limits and the Usage page's Limits tab. One ProviderLimit per
 * AI provider this deployment holds a key for, whether or not that provider can answer: a provider
 * with no usage API is reported as `unsupported` with a reason, never omitted, because "the page
 * only shows two of my four providers" reads as a bug rather than as an upstream limitation.
 *
 * Two shapes of limit exist in the world, and the type keeps them apart instead of flattening both
 * into "percent used":
 *
 *   windows   a plan meter — a share of an allowance over a period, with a reset. OpenCode Go.
 *   balance   prepaid credit — money on the account, no period. DeepSeek.
 *   cap       a key's spending ceiling with a remaining amount. OpenRouter.
 *
 * A provider may report more than one (OpenRouter reports both a cap and a spend history), which is
 * why they are separate nullable fields rather than a tagged union: the page draws whichever are
 * present. `assessment` is derived from all of them and is the only field the page must read to
 * decide whether to worry.
 *
 * Nothing here carries a secret, an account email or a key id. Percentages, reset instants, money
 * and counts only — the same standard the credentials list holds itself to (docs/extensions.md).
 *
 * @api-declaration
 * LimitProviderId, ProviderLimitState, LimitLevel — the closed vocabularies.
 * WindowProjection, LimitWindow — one plan window and where its current pace lands.
 * BalanceFigure, SpendFigure, KeyCap, LimitAssessment — the money shapes and the verdict.
 * ProviderLimit, ProviderLimitsReport — one provider, and the whole page.
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations only; nothing performs IO)
 *     state_ownership: []
 *     external_io:     []
 */

/** Every provider this page knows how to ask, or knows it cannot ask. The order is the order the
 *  page renders: the plan first, then the prepaid balances, then the ones with nothing to read. */
export const LIMIT_PROVIDER_IDS = [
  'opencode-go',
  'deepseek',
  'openrouter',
  'gemini',
  'voyage',
  'openai',
  'opendesign',
] as const;
export type LimitProviderId = (typeof LIMIT_PROVIDER_IDS)[number];

/** `ok` means the upstream answered and was understood. `missing` means no key is saved, so there
 *  is nothing to ask. `unsupported` means the provider publishes no usage or balance API at all.
 *  `error` means it was asked and the answer was a failure — `reason` says which. */
export type ProviderLimitState = 'ok' | 'missing' | 'unsupported' | 'error';

/** The verdict, worst-first. `unknown` is not "fine": it means a limit exists but this page cannot
 *  say where the account will land, and the page must not render that as reassurance. */
export type LimitLevel = 'comfortable' | 'watch' | 'tight' | 'over' | 'exhausted' | 'unknown';

/** Where a window's current usage will land by its reset, at the pace observed so far. */
export interface WindowProjection {
  /** Percent of the window's allowance used by the reset, extrapolated from the current pace.
   *  Never below the live percent, so the projection can never read as "you will use less". */
  percentAtReset: number;
  /** Percentage points consumed per day over the elapsed part of the window. */
  percentPerDay: number;
  /** True when the window's length was assumed rather than reported. Only the monthly Go window
   *  needs this — the API reports a reset instant, not the cycle's start. */
  assumedCycle: boolean;
}

/** One plan window: a 5-hour rolling meter, a week, a month. */
export interface LimitWindow {
  /** Stable key — `rolling5h`, `weekly`, `monthly` today. */
  id: string;
  /** The label the provider's own console uses, so the two pages agree. */
  label: string;
  /** 0–100. The provider's account-wide meter, which is usually larger than this deployment's own
   *  share whenever the same key is used elsewhere. */
  usedPercent: number;
  /** True when the upstream reports this window as currently exhausted. */
  limited: boolean;
  /** ISO instant of the next reset, when the provider reports one. */
  resetsAt: string | null;
  /** The window's length in seconds, when known. Null means no projection is possible. */
  windowSeconds: number | null;
  projection: WindowProjection | null;
}

/** Prepaid credit on the account. `total` includes granted (promotional) credit. */
export interface BalanceFigure {
  currency: string;
  total: number;
  granted: number | null;
  toppedUp: number | null;
}

/** Provider-reported spend over a period, in USD. OpenRouter is the only one that reports this. */
export interface SpendFigure {
  dailyUsd: number | null;
  weeklyUsd: number | null;
  monthlyUsd: number | null;
}

/** A spending ceiling on the key itself, with what is left under it. */
export interface KeyCap {
  limitUsd: number;
  remainingUsd: number;
  /** The provider's own word for the period the cap resets over ("monthly", "weekly", "daily"),
   *  or null for a lifetime cap. The provider does not report the instant it resets, so this is a
   *  period name rather than a timestamp — and it is shown verbatim rather than reformatted. */
  resetInterval: string | null;
}

export interface LimitAssessment {
  level: LimitLevel;
  /** The window that produced the level, when it came from one rather than from a balance. */
  windowId: string | null;
  /** The window's projection, echoed so the page does not have to find the row again. */
  projectedPercent: number | null;
  /** Days of headroom left under a cap or balance at the locally observed spend rate, when one is
   *  known. Null when this page cannot tell — a provider that reports no per-call cost has no
   *  locally computable burn rate (io/llm/openaiCompatibleWire.ts records cost only when the
   *  provider sends it). */
  runwayDays: number | null;
}

/** This deployment's own recorded spend on a provider, from llm_calls. Deliberately separate from
 *  the provider's meter: the two answer different questions, and conflating them is what makes a
 *  usage page quietly wrong when a key is used outside Dibbler. */
export interface LocalSpend {
  calls: number;
  costUsd: number;
  /** Average per day over the lookback, so a weekly figure and a daily rate never disagree. */
  dailyUsd: number;
  lookbackDays: number;
}

export interface ProviderLimit {
  id: LimitProviderId;
  /** Display name — "OpenCode Go", "DeepSeek". */
  label: string;
  state: ProviderLimitState;
  /** The plan the provider says this account is on, when it says one. */
  plan: string | null;
  windows: LimitWindow[];
  balance: BalanceFigure | null;
  spend: SpendFigure | null;
  cap: KeyCap | null;
  assessment: LimitAssessment;
  local: LocalSpend | null;
  /** Why the state is not `ok`. Safe to display: it names the provider and the missing capability,
   *  never a value. */
  reason: string | null;
}

export interface ProviderLimitsReport {
  /** When the upstreams were read (not when the response was written). */
  generatedAt: string;
  /** How long the report may be served from cache. The page shows it so "as of" is honest. */
  cacheSeconds: number;
  providers: ProviderLimit[];
}
