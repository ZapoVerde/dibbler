/**
 * @file frontend/src/components/temporal/timerStripFormat.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — formats a timer's remaining time as the countdown string TimerStrip draws
 * @description
 * The derivation half of the timer banner. `formatRemaining` turns an absolute end timestamp plus
 * the caller's current clock into the text shown for one running timer: `M:SS` under an hour and
 * `H:MM:SS` once it passes one, with every component except the leading one zero-padded.
 *
 * It never reads the clock itself — `nowMs` is injected — so every timer in a render is measured
 * against the same instant, and the caller decides how often that instant advances. It clamps at
 * zero, so a timer that has already fired reads `0:00` rather than counting into negatives, and it
 * rounds the remaining milliseconds up: 500 ms left still shows one second, not zero.
 *
 * @api-declaration
 *   formatRemaining(endAt, nowMs) — countdown text for a timer ending at the ISO timestamp `endAt`,
 *     measured against `nowMs` (epoch milliseconds); clamps at `0:00`.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
export function formatRemaining(endAt: string, nowMs: number): string {
  const remainingMs = Math.max(0, new Date(endAt).getTime() - nowMs);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}
