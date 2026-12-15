/**
 * @file orchestrator/src/io/providerLimits/assess.ts
 * @stamp 2026-11-26
 * @architectural-role Pure Function — where a limit will land, and whether that is a problem
 * @description
 * The whole judgement of the Limits page, kept free of IO so it can be replayed against any clock.
 *
 * The question a person actually asks is not "what percent am I at" but "will I run out before it
 * resets, and do I need to top something up". So every window is projected forward at the pace
 * observed so far — percent used ÷ fraction of the window elapsed — and the projection, not the
 * live percent, is what the verdict reads. A meter at 40% two hours into a five-hour window is a
 * different fact from 40% four hours in, and only the projection tells them apart.
 *
 * Three deliberate refusals:
 *
 *   - **No projection from too little elapsed time.** Within the first tenth of a window, one call
 *     can look like a runaway. `projectWindow` returns null instead of a number nobody should act
 *     on, and the verdict then falls back to the live percent.
 *   - **No projection without a window length.** The provider reports when a window resets, not
 *     when it started. The 5-hour and weekly lengths are known (that is what they are called); the
 *     monthly one is inferred as one calendar month before its reset and flagged `assumedCycle`,
 *     because Go bills monthly and reports the cycle end. A window whose length nobody can state
 *     gets no projection rather than a guessed one.
 *   - **No runway without a comparable rate.** A prepaid balance has no period, so the only rate is
 *     this deployment's own recorded daily spend, and with none recorded the answer is "cannot say".
 *     A key cap *does* have a period, so it is projected from the provider's own spend within that
 *     period (`capPeriod` + `spendInCapPeriod`) and never from a 30-day average — a $5 daily cap with
 *     $4.99 left is one day of headroom, not a hundred.
 *
 * @api-declaration
 *   projectWindow(window, now) — the projection for one window, or null when it cannot be trusted
 *   capPeriod(interval, now) — the UTC period a periodic cap counts over and how far through it now is
 *   monthBefore(instant) — the same calendar moment one month earlier, clamped for short months
 *   assessLimits(input) — the worst verdict across every signal, plus the window that produced it
 *   levelRank(level) — ordering helper, so "worst" is comparable rather than a chain of ifs
 *
 * @contract
 *   assertions:
 *     purity:          pure (every input is a value; `now` is passed in, never read)
 *     state_ownership: []
 *     external_io:     []
 */

import type {
  BalanceFigure,
  KeyCap,
  LimitAssessment,
  LimitLevel,
  LimitWindow,
  LocalSpend,
  SpendFigure,
  WindowProjection,
} from './types.js';

const DAY_MS = 86_400_000;
const MONTH_MS = 30 * DAY_MS;

/** A projection is refused below this fraction of a window: see the header. */
const MIN_ELAPSED_FRACTION = 0.1;

/** Verdict thresholds on a projected percent. Chosen so that "watch" starts while there is still
 *  most of a window to correct in, and "tight" is the point a top-up is worth considering now
 *  rather than after the next failure. */
const THRESHOLD_TIGHT = 85;
const THRESHOLD_WATCH = 60;

/** Runway thresholds in days, applied only when a burn rate is actually known. */
const RUNWAY_TIGHT_DAYS = 7;
const RUNWAY_WATCH_DAYS = 30;

const RANK: Record<LimitLevel, number> = {
  exhausted: 5,
  over: 4,
  tight: 3,
  watch: 2,
  comfortable: 1,
  unknown: 0,
};

export function levelRank(level: LimitLevel): number {
  return RANK[level];
}

/** The same calendar moment one month earlier. Date's own month arithmetic rolls 31 March to
 *  3 March; clamping to the last day of the target month keeps a "one month" span at ≤ 31 days
 *  rather than silently stretching it. */
export function monthBefore(instant: Date): Date {
  const year = instant.getUTCFullYear();
  const month = instant.getUTCMonth();
  const day = instant.getUTCDate();
  const targetYear = month === 0 ? year - 1 : year;
  const targetMonth = month === 0 ? 11 : month - 1;
  const daysInTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, daysInTarget)));
}

/** Milliseconds a window spans, when its length is knowable. */
function windowMs(window: LimitWindow, resetsAt: Date): number | null {
  if (window.windowSeconds !== null && window.windowSeconds > 0) return window.windowSeconds * 1000;
  if (window.id === 'monthly') {
    const start = monthBefore(resetsAt);
    const span = resetsAt.getTime() - start.getTime();
    return span > 0 ? span : MONTH_MS;
  }
  return null;
}

/**
 * Where this window's usage lands by its reset, at the pace seen so far.
 *
 * `percentAtReset` is floored at the live percent: a projection may say "you will use more", never
 * "you will use less than you already have", which is the one direction that would read as
 * reassurance while being impossible.
 */
export function projectWindow(window: LimitWindow, now: Date): WindowProjection | null {
  if (window.resetsAt === null) return null;
  const resetsAt = new Date(window.resetsAt);
  if (Number.isNaN(resetsAt.getTime())) return null;

  const span = windowMs(window, resetsAt);
  if (span === null) return null;

  const remaining = Math.max(0, resetsAt.getTime() - now.getTime());
  const elapsed = Math.min(span, Math.max(0, span - remaining));
  const elapsedFraction = elapsed / span;
  if (elapsedFraction < MIN_ELAPSED_FRACTION) return null;

  const percentPerDay = (window.usedPercent / elapsedFraction) * (DAY_MS / span);
  const percentAtReset = Math.max(window.usedPercent, window.usedPercent / elapsedFraction);
  return {
    percentAtReset: round1(percentAtReset),
    percentPerDay: round1(percentPerDay),
    assumedCycle: window.windowSeconds === null,
  };
}

export interface AssessInput {
  windows: readonly LimitWindow[];
  balance: BalanceFigure | null;
  cap: KeyCap | null;
  spend: SpendFigure | null;
  local: LocalSpend | null;
  now: Date;
}

interface Candidate {
  level: LimitLevel;
  windowId: string | null;
  projectedPercent: number | null;
}

function worst(candidates: Candidate[]): Candidate {
  let best: Candidate = { level: 'unknown', windowId: null, projectedPercent: null };
  for (const candidate of candidates) {
    if (levelRank(candidate.level) > levelRank(best.level)) best = candidate;
  }
  return best;
}

/** A cap's spend within its own reset period, so a daily ceiling is compared with today's spend
 *  rather than with a thirty-day average. Null when the provider did not report the matching
 *  period — the verdict then falls back to `unknown` instead of using the wrong window. */
function spendInCapPeriod(cap: KeyCap, spend: SpendFigure | null): number | null {
  if (spend === null) return null;
  const interval = cap.resetInterval?.toLowerCase() ?? null;
  if (interval === 'daily') return spend.dailyUsd;
  if (interval === 'weekly') return spend.weeklyUsd;
  if (interval === 'monthly') return spend.monthlyUsd;
  return null;
}

/**
 * The UTC period a periodic cap counts over, and how far through it `now` is.
 *
 * These are the same boundaries the providers state in their own docs — a UTC day, a Monday-start
 * UTC week, a UTC calendar month — so no assumption beyond the one the reset name already makes.
 * `elapsedFraction` is what lets a mid-period cap be projected the way a plan window is: $1 spent by
 * noon against a $5 daily cap is not "20% of the cap used", it is "on pace for $2".
 *
 * Null for a lifetime cap (no interval) or an interval this page does not know.
 */
export function capPeriod(interval: string | null, now: Date): { end: Date; elapsedFraction: number } | null {
  if (interval === null) return null;
  const name = interval.toLowerCase();
  const day = 86_400_000;
  const startOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  if (name === 'daily') {
    const start = startOfDay;
    const end = start + day;
    return { end: new Date(end), elapsedFraction: (now.getTime() - start) / day };
  }
  if (name === 'weekly') {
    // getUTCDay(): 0 = Sunday. Shift so Monday is 0, matching the providers' Monday-start week.
    const offset = (now.getUTCDay() + 6) % 7;
    const start = startOfDay - offset * day;
    const end = start + 7 * day;
    return { end: new Date(end), elapsedFraction: (now.getTime() - start) / (7 * day) };
  }
  if (name === 'monthly') {
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    return { end: new Date(end), elapsedFraction: (now.getTime() - start) / (end - start) };
  }
  return null;
}

/**
 * The verdict for one provider.
 *
 * Windows are the strongest signal, so they are tried first and a bad window always wins over a
 * healthy prepaid balance (the balance is not the thing that will refuse the next request). Within
 * the windows the worst projection wins, because a weekly window at 20% does not rescue a five-hour
 * window about to be spent.
 *
 * Balances and caps only produce a verdict when the locally recorded spend makes a runway
 * computable; otherwise they contribute `unknown`, which the page must render as "cannot say" and
 * never as "fine".
 */
export function assessLimits(input: AssessInput): LimitAssessment {
  const candidates: Candidate[] = [];

  const limited = input.windows.find((window) => window.limited);
  if (limited) {
    candidates.push({ level: 'exhausted', windowId: limited.id, projectedPercent: null });
  }

  let bestProjection: { level: LimitLevel; windowId: string; percent: number } | null = null;
  for (const window of input.windows) {
    const projection = projectWindow(window, input.now);
    const percent = projection?.percentAtReset ?? window.usedPercent;
    const level: LimitLevel =
      percent >= 100 ? 'over' : percent >= THRESHOLD_TIGHT ? 'tight' : percent >= THRESHOLD_WATCH ? 'watch' : 'comfortable';
    if (bestProjection === null || levelRank(level) > levelRank(bestProjection.level)) {
      bestProjection = { level, windowId: window.id, percent: projection?.percentAtReset ?? window.usedPercent };
    }
  }
  if (bestProjection) {
    candidates.push({
      level: bestProjection.level,
      windowId: bestProjection.windowId,
      projectedPercent: round1(bestProjection.percent),
    });
  }

  const dailyUsd = input.local !== null && input.local.dailyUsd > 0 ? input.local.dailyUsd : null;
  const runway = (money: number): number | null => (dailyUsd === null ? null : round1(money / dailyUsd));

  let runwayDays: number | null = null;

  if (input.cap) {
    const cap = input.cap;
    const periodSpend = spendInCapPeriod(cap, input.spend);
    const percentUsed = cap.limitUsd > 0 ? ((cap.limitUsd - cap.remainingUsd) / cap.limitUsd) * 100 : 0;
    const period = capPeriod(cap.resetInterval, input.now);

    if (cap.remainingUsd <= 0) {
      candidates.push({ level: 'exhausted', windowId: null, projectedPercent: round1(percentUsed) });
    } else if (period !== null && periodSpend !== null && periodSpend > 0) {
      // A periodic cap is projected the same way a plan window is: the spend so far at the pace of
      // the period elapsed. $1 by noon against a $5 daily cap is not "20% used", it is "on pace for
      // $2". Using this deployment's 30-day average instead would compare a daily ceiling with a
      // monthly rate, which is how a $5 daily cap reads as "a hundred days of headroom".
      const projectedSpend = periodSpend / Math.max(period.elapsedFraction, 1 / 24);
      const projectedPercent = cap.limitUsd > 0 ? (projectedSpend / cap.limitUsd) * 100 : 0;
      const level: LimitLevel =
        projectedSpend > cap.limitUsd
          ? 'over'
          : projectedPercent >= THRESHOLD_TIGHT
            ? 'tight'
            : projectedPercent >= THRESHOLD_WATCH
              ? 'watch'
              : 'comfortable';
      candidates.push({ level, windowId: null, projectedPercent: round1(projectedPercent) });
    } else {
      // A lifetime cap (or a periodic one whose period spend was not reported): only a local burn
      // rate can say anything, and if there is none the answer is `unknown`.
      const days = runway(Math.max(0, cap.remainingUsd));
      if (cap.resetInterval === null && days !== null) {
        runwayDays = days;
        candidates.push({ level: runwayLevel(days), windowId: null, projectedPercent: round1(percentUsed) });
      } else {
        candidates.push({ level: 'unknown', windowId: null, projectedPercent: round1(percentUsed) });
      }
    }
  }

  if (input.balance) {
    // A non-USD balance is reported verbatim but never converted: the exchange rate this page would
    // have to invent is exactly the kind of silent drift 0078 refuses for costs. So a CNY balance
    // contributes `unknown` — the page shows the number and says no runway can be computed.
    const usd = input.balance.currency.toUpperCase() === 'USD';
    if (!usd) {
      candidates.push({ level: 'unknown', windowId: null, projectedPercent: null });
    } else {
      const days = runway(Math.max(0, input.balance.total));
      if (input.balance.total <= 0) {
        candidates.push({ level: 'exhausted', windowId: null, projectedPercent: null });
      } else if (days === null) {
        // A positive balance with no locally recorded cost is still good news for the next request,
        // but nothing here can say for how long. `unknown`, not `comfortable`.
        candidates.push({ level: 'unknown', windowId: null, projectedPercent: null });
      } else {
        runwayDays = runwayDays === null ? days : Math.min(runwayDays, days);
        candidates.push({ level: runwayLevel(days), windowId: null, projectedPercent: null });
      }
    }
  }

  // A provider whose only figure is a spend history and whose key has no cap has no limit to report
  // on at all. That is a real answer, and it must not be rendered as `comfortable`.
  if (input.spend && input.cap === null && input.balance === null && input.windows.length === 0) {
    candidates.push({ level: 'unknown', windowId: null, projectedPercent: null });
  }

  const verdict = worst(candidates);
  return {
    level: verdict.level,
    windowId: verdict.windowId,
    projectedPercent: verdict.projectedPercent,
    runwayDays,
  };
}

function runwayLevel(days: number): LimitLevel {
  if (days < RUNWAY_TIGHT_DAYS) return 'tight';
  if (days < RUNWAY_WATCH_DAYS) return 'watch';
  return 'comfortable';
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}
