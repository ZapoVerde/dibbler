/**
 * @file frontend/src/api/pricing.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the one formatter that renders a vendor per-token price as $/1M
 * @description
 * Model lists arrive with prices as per-token USD strings (OpenRouter only — DeepSeek's /models has
 * no pricing field at all), which nobody reads directly. This module owns the single conversion to
 * the unit every provider's own pricing page uses, so a "$ per 1M tokens" figure is computed one
 * way everywhere it appears rather than re-derived in each picker or settings row.
 *
 * The formatting rule is about not lying with a rounded number. Plain toFixed(2) turns anything
 * under half a cent per 1M into "$0.00", which is common for cheap models and would read as free;
 * sub-cent prices therefore keep four decimals so a real (if tiny) price stays visibly distinct
 * from a genuinely free model. The formatter is stateless and does not fetch, cache or decide
 * which models to show.
 *
 * @api-declaration
 * formatPricePerMillion(perToken) — multiplies a per-token USD string by 1M and returns '$0' for
 *   zero, four decimals under $0.01, otherwise two
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

/** Per-token USD strings straight from the vendor (OpenRouter only — DeepSeek's /models has no
 *  pricing field at all) shown as $ per 1M tokens, the unit every provider's own pricing page
 *  actually uses. Plain toFixed(2) goes to "$0.00" for anything under half a cent per 1M tokens,
 *  which is common for cheap models — fall back to 4 decimals so a real (if tiny) price is still
 *  visibly distinct from a genuinely free model. */
export function formatPricePerMillion(perToken: string): string {
  const perMillion = Number(perToken) * 1_000_000;
  if (perMillion === 0) return '$0';
  return perMillion < 0.01 ? `$${perMillion.toFixed(4)}` : `$${perMillion.toFixed(2)}`;
}
