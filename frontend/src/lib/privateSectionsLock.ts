/**
 * @file frontend/src/lib/privateSectionsLock.ts
 * @stamp 2026-11-17
 * @architectural-role Pure Function — the Urge/Quotes privacy prompt's idle-timeout bounds
 * @description
 * The frontend half of the private-section timeout. The authoritative clamp lives in the admin
 * request parser (orchestrator/src/server/adminSettingsParsing.ts); this copy keeps the settings
 * input honest before a save and gives the lock overlay a sane fallback when a deployment predates
 * the field or the read failed. Both sides use five minutes as the default and cap at four hours.
 *
 * 0 is meaningful: it means the prompt never re-locks once entered.
 *
 * @api-declaration
 *   DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES, MAX_PRIVATE_SECTIONS_IDLE_MINUTES — the bounds.
 *   normalizePrivateSectionsIdleMinutes(value) — round and clamp; invalid input -> the default.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES = 5;
export const MAX_PRIVATE_SECTIONS_IDLE_MINUTES = 240;

export function normalizePrivateSectionsIdleMinutes(value: unknown): number {
  if (typeof value === 'string' && value.trim() === '') {
    return DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES;
  }
  const minutes = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_PRIVATE_SECTIONS_IDLE_MINUTES;
  return Math.min(MAX_PRIVATE_SECTIONS_IDLE_MINUTES, Math.max(0, Math.round(minutes)));
}
