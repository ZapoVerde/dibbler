/**
 * @file frontend/src/components/usage/limitsFormat.ts
 * @stamp 2026-11-26
 * @architectural-role Pure Function — the display rules for the Limits tab
 * @description
 * Every word and number the Limits tab puts on screen passes through here, so the tone of a verdict
 * is decided in one place rather than re-derived per card. The rules are about not reassuring
 * somebody the page cannot vouch for:
 *
 *   - `unknown` never reads as "fine". It says what is missing and why.
 *   - A percent is never shown without its window. "40%" alone invites the question the page exists
 *     to answer, and the answer differs between a five-hour window and a month.
 *   - A projection is labelled as one. It is an extrapolation from the pace so far, and presenting
 *     it as a fact would make the page wrong the moment somebody stops typing for an afternoon.
 *   - A runway is only shown when there is one. Null is "cannot say", never "infinite".
 *
 * It fetches nothing and holds no state; each function takes a stored value and returns what to
 * render.
 *
 * @api-declaration
 * levelLabel(level), levelTone(level) — the words and the CSS tone for a verdict
 * stateLabel(state) — why a provider's card has no numbers
 * formatUsd, formatPercent, formatBalance — the number formatters (sub-cent costs keep precision)
 * formatReset(iso, now) — "in 4h 12m", or "—" on nothing/invalid
 * projectionSentence(window) — the one-line "at this pace …" reading, or null when there is none
 * runwaySentence(assessment) — the one-line "about N days left" reading, or null when unknown
 * unknownReason(provider) — why an answered provider still has no verdict, or null
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { LimitAssessment, LimitLevel, LimitWindow, ProviderLimit, ProviderLimitState } from '../../api/types';

export function levelLabel(level: LimitLevel): string {
  if (level === 'comfortable') return 'Within limits';
  if (level === 'watch') return 'Worth watching';
  if (level === 'tight') return 'Tight';
  if (level === 'over') return 'Will exceed';
  if (level === 'exhausted') return 'Exhausted';
  return 'Cannot tell';
}

/** A CSS suffix, not a colour: the palette lives in UsageView.css so both themes stay readable. */
export function levelTone(level: LimitLevel): string {
  if (level === 'comfortable') return 'ok';
  if (level === 'watch') return 'watch';
  if (level === 'tight' || level === 'over') return 'tight';
  if (level === 'exhausted') return 'over';
  return 'unknown';
}

export function stateLabel(state: ProviderLimitState): string {
  if (state === 'ok') return 'Reading';
  if (state === 'missing') return 'Not connected';
  if (state === 'unsupported') return 'No usage API';
  return 'Unreadable';
}

const usdFormatter = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const preciseUsdFormatter = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Same rule as the rest of the Usage page: a single call is routinely under a cent, and rounding it
 *  to "$0.00" would read as free. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Math.abs(value) < 1 ? `$${preciseUsdFormatter.format(value)}` : `$${usdFormatter.format(value)}`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${Math.round(value)}%`;
}

/** A balance in its own currency. Deliberately not converted: the page has no exchange rate it
 *  could honestly apply, and a converted figure would be a guess wearing a dollar sign. */
export function formatBalance(currency: string, total: number): string {
  if (!Number.isFinite(total)) return '—';
  const prefix = currency.toUpperCase() === 'USD' ? '$' : `${currency.toUpperCase()} `;
  return `${prefix}${total.toFixed(2)}`;
}

/** "in 4h 12m" / "in 3d 2h" / "now". Relative rather than absolute because the useful question is
 *  "how long have I got", and a clock time makes the reader do that subtraction. */
export function formatReset(iso: string | null, now: Date): string {
  if (iso === null) return '—';
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return '—';
  const ms = target.getTime() - now.getTime();
  if (ms <= 0) return 'resetting now';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `in ${hours}h ${minutes % 60}m`;
  return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function projectionSentence(window: LimitWindow): string | null {
  if (window.projection === null) return null;
  const projected = formatPercent(window.projection.percentAtReset);
  if (window.projection.percentAtReset >= 100) {
    return `At this pace it runs out before the reset — heading for ${projected}.`;
  }
  return `At this pace, ${projected} used by the reset.`;
}

export function runwaySentence(assessment: LimitAssessment): string | null {
  if (assessment.runwayDays === null) return null;
  const days = assessment.runwayDays;
  if (days < 1) return 'Under a day of headroom at the current rate.';
  return `About ${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'} of headroom at the current rate.`;
}

/**
 * Why a provider that answered has no verdict, said in terms of what is actually missing.
 *
 * A provider can be `ok` — it was asked and it answered — while still having nothing a verdict can
 * be built from: a balance in a currency this page refuses to convert, a spend history under a key
 * with no ceiling, or a balance with no locally recorded cost to divide by. The card then shows
 * "Cannot tell", and that has to come with the missing piece rather than reading as a shrug.
 *
 * Null when the provider is not in that position (it has windows, or a real error already carries
 * its own reason).
 */
export function unknownReason(provider: ProviderLimit): string | null {
  if (provider.state !== 'ok' || provider.assessment.level !== 'unknown') return null;
  if (provider.windows.length > 0) return null;
  if (provider.balance !== null && provider.balance.currency.toUpperCase() !== 'USD') {
    return `This balance is in ${provider.balance.currency.toUpperCase()}, and this page does not convert currencies — so it shows the amount and claims no runway.`;
  }
  if (provider.balance !== null && (provider.local === null || provider.local.costUsd === 0)) {
    return 'There is credit on the account, but Dibbler records no cost for this provider\'s calls, so there is no burn rate to project from.';
  }
  if (provider.cap === null && provider.spend !== null) {
    return 'This key has no spending ceiling, so the provider reports spend but nothing limits it.';
  }
  if (provider.cap !== null) {
    return 'This key has a spending ceiling, but the provider has not reported spend for the period it resets over.';
  }
  return null;
}

/** The percent as a bar width, clamped so a provider reporting 140% does not overflow the track. */
export function barWidth(percent: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  return `${clamped}%`;
}

/** Where the projection marker sits on the bar, so the extrapolated figure is visible rather than
 *  hidden in a sentence. Null when there is no projection. */
export function projectionMarker(window: LimitWindow): string | null {
  if (window.projection === null) return null;
  return barWidth(window.projection.percentAtReset);
}
