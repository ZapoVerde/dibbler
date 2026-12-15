/**
 * @file frontend/src/api/types/usage.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written usage-report and tool-usage response shapes
 * @description
 * The wire shapes for GET /v1/usage, GET /v1/usage/tools and GET /v1/usage/limits: the kind/scope
 * vocabularies, the token and cost totals, the per-kind/model/user/day/row breakdowns, the separate
 * tool-invocation report, and the Limits tab's per-provider plan windows, balances and verdicts.
 * Token fields are totals over successful and failed calls; a null model means the row predates
 * model logging. `ToolCatalogEntry` lives here because the usage page and the chat settings picker
 * read the same catalogue response.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * UsageKind, UsageScope — the llm_calls vocabulary and whose usage a report covers
 * UsageTotals and UsageKindRow, UsageModelRow, UsageUserRow, UsageDayRow — the shared totals
 *   and each breakdown row
 * UsageCallRow — one recent call
 * UsageReport — one complete report per tab
 * ToolCatalogEntry — one registered tool as a picker sees it
 * ToolUsageTotals, ToolUsageToolRow, ToolUsageDayRow, ToolUsageUserRow, ToolUsageCallRow,
 *   ToolUsageReport — the tool-invocation totals, breakdowns and report
 * LimitProviderId, ProviderLimitState, LimitLevel, WindowProjection, LimitWindow, BalanceFigure,
 *   SpendFigure, KeyCap, LimitAssessment, LocalSpend, ProviderLimit, ProviderLimitsReport — the
 *   Limits tab's shapes (orchestrator/src/io/providerLimits/types.ts)
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** GET /v1/usage (orchestrator/src/io/usage.ts). `kind` is the llm_calls vocabulary; the Usage
 *  page uses one report per tab, with the summary tab leaving kind unset. Token fields are totals
 *  over successful and failed calls — failed/refused rows carry no token counts, so they only
 *  affect `calls`/`failedCalls`. Null model means a row predates model logging (0078). */
export type UsageKind = 'chat' | 'agent_routine' | 'system';

/** Whose usage a report covers. 'household' is admin-only and comes back 403 otherwise. */
export type UsageScope = 'user' | 'household';

export interface UsageTotals {
  calls: number;
  okCalls: number;
  failedCalls: number;
  promptTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  /** Sum of provider-reported charges only; see costReportedCalls for coverage. */
  costUsd: number;
  costReportedCalls: number;
}

export interface UsageKindRow extends UsageTotals {
  kind: UsageKind;
}

export interface UsageModelRow extends UsageTotals {
  model: string | null;
  connectionName: string | null;
}

/** One member's share of an install report. Empty on a personal report. */
export interface UsageUserRow extends UsageTotals {
  userId: string;
  name: string | null;
}

export interface UsageDayRow extends UsageTotals {
  day: string;
  kind: UsageKind;
}

export interface UsageCallRow {
  callId: string;
  kind: UsageKind;
  taskId: string;
  taskLabel: string | null;
  outcome: 'ok' | 'refused' | 'error';
  model: string | null;
  connectionName: string | null;
  promptTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number | null;
  createdAt: string;
}

/** One registered tool as the chat settings picker sees it. `defaultEnabled` marks the everyday
 *  set a new chat starts with; everything else is still loadable by the assistant on demand. */
export interface ToolCatalogEntry {
  name: string;
  description: string;
  domain: { id: string; name: string };
  defaultEnabled: boolean;
}

export interface UsageReport {
  days: number | null;
  from: string;
  to: string;
  timezone: string;
  kind: UsageKind | null;
  /** Echoed from the request, so the page labels itself from the response it actually got. */
  scope: UsageScope;
  totals: UsageTotals;
  byKind: UsageKindRow[];
  byModel: UsageModelRow[];
  byUser: UsageUserRow[];
  byDay: UsageDayRow[];
  recent: UsageCallRow[];
}

/** GET /v1/usage/tools — tool invocations, which llm_calls never sees. */
export interface ToolUsageTotals {
  calls: number;
  okCalls: number;
  errorCalls: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
}

export interface ToolUsageToolRow extends ToolUsageTotals {
  toolName: string;
  domainId: string | null;
}

export interface ToolUsageDayRow {
  day: string;
  calls: number;
  errorCalls: number;
}

export interface ToolUsageUserRow {
  userId: string;
  name: string | null;
  calls: number;
  errorCalls: number;
  avgLatencyMs: number;
}

export interface ToolUsageCallRow {
  callId: string;
  toolName: string;
  domainId: string | null;
  kind: UsageKind;
  taskId: string;
  outcome: 'ok' | 'error';
  latencyMs: number;
  error: string | null;
  createdAt: string;
}

export interface ToolUsageReport {
  days: number | null;
  from: string;
  to: string;
  timezone: string;
  scope: UsageScope;
  totals: ToolUsageTotals;
  byTool: ToolUsageToolRow[];
  byDay: ToolUsageDayRow[];
  byUser: ToolUsageUserRow[];
  recent: ToolUsageCallRow[];
}

// orchestrator/src/io/providerLimits/types.ts ProviderLimitsReport — the Usage page's Limits tab.
/** Every provider this page knows how to ask, or knows it cannot ask. */
export type LimitProviderId = 'opencode-go' | 'deepseek' | 'openrouter' | 'gemini' | 'voyage' | 'openai' | 'opendesign';

/** `ok` answered and understood; `missing` no key saved; `unsupported` no usage API exists;
 *  `error` asked and it failed — `reason` says which. */
export type ProviderLimitState = 'ok' | 'missing' | 'unsupported' | 'error';

/** Worst-first. `unknown` is not "fine": a limit exists but this page cannot say where it lands,
 *  and it must never be rendered as reassurance. */
export type LimitLevel = 'comfortable' | 'watch' | 'tight' | 'over' | 'exhausted' | 'unknown';

export interface WindowProjection {
  /** Percent of the window's allowance used by its reset, extrapolated from the pace so far. */
  percentAtReset: number;
  /** Percentage points per day over the elapsed part of the window. */
  percentPerDay: number;
  /** True when the window's length was assumed rather than stated (the monthly Go window). */
  assumedCycle: boolean;
}

export interface LimitWindow {
  id: string;
  label: string;
  /** 0–100, account-wide — usually larger than this deployment's own share. */
  usedPercent: number;
  limited: boolean;
  resetsAt: string | null;
  windowSeconds: number | null;
  projection: WindowProjection | null;
}

export interface BalanceFigure {
  currency: string;
  total: number;
  granted: number | null;
  toppedUp: number | null;
}

export interface SpendFigure {
  dailyUsd: number | null;
  weeklyUsd: number | null;
  monthlyUsd: number | null;
}

export interface KeyCap {
  limitUsd: number;
  remainingUsd: number;
  /** The provider's own word for the period ("monthly", "weekly", "daily"), or null for a lifetime
   *  cap. A period name, not an instant — the provider does not report when it resets. */
  resetInterval: string | null;
}

export interface LimitAssessment {
  level: LimitLevel;
  windowId: string | null;
  projectedPercent: number | null;
  /** Days of headroom at the locally observed spend rate; null when no burn rate is knowable. */
  runwayDays: number | null;
}

/** This deployment's own recorded spend on one provider. Separate from the provider's meter on
 *  purpose: the meter is account-wide and the two genuinely differ. */
export interface LocalSpend {
  calls: number;
  costUsd: number;
  dailyUsd: number;
  lookbackDays: number;
}

export interface ProviderLimit {
  id: LimitProviderId;
  label: string;
  state: ProviderLimitState;
  plan: string | null;
  windows: LimitWindow[];
  balance: BalanceFigure | null;
  spend: SpendFigure | null;
  cap: KeyCap | null;
  assessment: LimitAssessment;
  local: LocalSpend | null;
  /** Why the state is not `ok`. Safe to display: names the provider and the missing capability. */
  reason: string | null;
}

export interface ProviderLimitsReport {
  generatedAt: string;
  cacheSeconds: number;
  providers: ProviderLimit[];
}
