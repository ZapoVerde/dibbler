/**
 * @file orchestrator/src/io/providerLimits/parse.ts
 * @stamp 2026-11-26
 * @architectural-role Pure Function — each provider's limits response, normalised
 * @description
 * One small parser per upstream, kept separate from the network so each shape is testable without
 * the internet and a schema rename fails this file's verification rather than a live page.
 *
 * Every parser returns `{ ok: true, value }` or `{ ok: false, reason }` and never throws. That is
 * deliberate: an upstream that changes its body must degrade to a stated failure on one provider's
 * card, not take the page down for the others. The reason strings name the provider and the field
 * that was missing — never a value — so they are safe on screen and in a log.
 *
 * The three shapes were taken from the providers' own documentation and confirmed against live
 * responses where a key was available:
 *
 *   OpenCode Go   GET /zen/go/v1/usage          {"usage":{"rolling":{...},"weekly":{...},"monthly":{...}}}
 *   DeepSeek      GET /user/balance             {"is_available":true,"balance_infos":[{"currency":"USD",...}]}
 *   OpenRouter    GET /api/v1/key               {"data":{"limit":..,"limit_remaining":..,"usage_daily":..}}
 *
 * OpenCode Go's meters carry a status and a percent, not dollars — the allowance is per model and
 * lives in the console, so it is deliberately not invented here. Gemini, Voyage and OpenDesign
 * publish no key-readable limits endpoint at all and are reported as `unsupported` by the reader
 * rather than parsed.
 *
 * @api-declaration
 *   parseGoWindows(body) — the three plan windows, with their lengths where they are known
 *   parseDeepSeekBalance(body) — the USD figure, preferring it over any other currency
 *   parseOpenRouterKey(body) — spend history, the key's own cap, and the remaining amount
 *   ParseResult — { ok, value } | { ok: false, reason }
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { BalanceFigure, KeyCap, LimitWindow, SpendFigure } from './types.js';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** The two windows whose length is stated by their own name. The monthly window's cycle start is
 *  not reported, so its length stays null and assess.ts infers it (and flags that it did). */
const WINDOW_SECONDS: Record<string, number | null> = {
  rolling: 5 * 60 * 60,
  weekly: 7 * 24 * 60 * 60,
  monthly: null,
};

const WINDOW_LABELS: Record<string, string> = {
  rolling: '5-hour',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** An ISO instant, or null when absent/unparseable. Timestamps are normalised here so the wire
 *  shape is always ISO even when a provider omits the milliseconds. */
function instant(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * OpenCode Go's three meters.
 *
 * `percent` is the only quantity the API reports, and it is account-wide: the same key used
 * anywhere else moves this number. The page says so rather than implying the figure is this
 * deployment's own spend — that is what `local` is for.
 *
 * A meter whose `percent` is missing is skipped rather than read as zero; the difference between
 * "0% used" and "not reported" is the whole point of the page.
 */
export function parseGoWindows(body: unknown): ParseResult<LimitWindow[]> {
  const usage = record(record(body)?.usage);
  if (usage === null) return { ok: false, reason: 'OpenCode Go did not return a usage block' };

  const windows: LimitWindow[] = [];
  for (const [id, seconds] of Object.entries(WINDOW_SECONDS)) {
    const meter = record(usage[id]);
    if (meter === null) continue;
    const percent = num(meter.percent);
    if (percent === null) continue;
    windows.push({
      id,
      label: WINDOW_LABELS[id] ?? id,
      usedPercent: Math.min(100, Math.max(0, Math.round(percent * 10) / 10)),
      limited: meter.status === 'rate-limited',
      resetsAt: instant(meter.resetsAt),
      windowSeconds: seconds,
      projection: null,
    });
  }

  if (windows.length === 0) return { ok: false, reason: 'OpenCode Go returned no usage windows' };
  return { ok: true, value: windows };
}

/**
 * DeepSeek's prepaid balance.
 *
 * The response can carry more than one currency; USD is preferred because every other figure on
 * this page is dollars and converting would require an exchange rate this module has no business
 * inventing. When only CNY is present the figure is still returned with its own currency and the
 * page shows it verbatim, unconverted, with no runway — see assess.ts.
 */
export function parseDeepSeekBalance(body: unknown): ParseResult<BalanceFigure> {
  const root = record(body);
  if (root === null) return { ok: false, reason: 'DeepSeek did not return a balance body' };
  const infos = Array.isArray(root.balance_infos) ? root.balance_infos : null;
  if (infos === null) return { ok: false, reason: 'DeepSeek returned no balance_infos' };

  const parsed: BalanceFigure[] = [];
  for (const entry of infos) {
    const row = record(entry);
    if (row === null) continue;
    const currency = text(row.currency);
    const total = num(row.total_balance);
    if (currency === null || total === null) continue;
    parsed.push({
      currency,
      total,
      granted: num(row.granted_balance),
      toppedUp: num(row.topped_up_balance),
    });
  }
  if (parsed.length === 0) return { ok: false, reason: 'DeepSeek returned no usable balance entry' };

  const preferred = parsed.find((entry) => entry.currency.toUpperCase() === 'USD') ?? parsed[0]!;
  return { ok: true, value: preferred };
}

/**
 * OpenRouter's key status.
 *
 * `limit` is the key's own spending ceiling and `limit_remaining` what is left under it; both are
 * null when the key has no ceiling, which is the common case and not an error. The spend figures
 * are the account's (or key's) totals over UTC day/week/month, and they are the only provider here
 * that reports a spend history at all — which is what lets the page compare OpenRouter's own view
 * with the local one.
 *
 * The label is deliberately dropped: it is the key's own masked prefix, and this page has no need
 * for any part of a secret.
 */
export function parseOpenRouterKey(body: unknown): ParseResult<{ spend: SpendFigure; cap: KeyCap | null }> {
  const data = record(record(body)?.data);
  if (data === null) return { ok: false, reason: 'OpenRouter did not return a key block' };

  const spend: SpendFigure = {
    dailyUsd: num(data.usage_daily),
    weeklyUsd: num(data.usage_weekly),
    monthlyUsd: num(data.usage_monthly),
  };
  if (spend.dailyUsd === null && spend.weeklyUsd === null && spend.monthlyUsd === null) {
    return { ok: false, reason: 'OpenRouter returned no usage figures' };
  }

  const limit = num(data.limit);
  const remaining = num(data.limit_remaining);
  const resetInterval = text(data.limit_reset);
  const cap: KeyCap | null =
    limit !== null && remaining !== null ? { limitUsd: limit, remainingUsd: remaining, resetInterval } : null;

  return { ok: true, value: { spend, cap } };
}
