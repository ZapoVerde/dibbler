/**
 * @file orchestrator/src/orchestrator/chatMemorySync/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the sync window's positive-integer parsing and its fallbacks
 * @description
 * The two settings that size the sync window are stored as strings and may be absent, empty or
 * garbage; toPositiveInt is the one rule that turns any of those into a usable number, falling back
 * to the same defaults Canonize used before the settings existed. Keeping the defaults beside the
 * parser means the fallback policy is stated once rather than at each call site.
 *
 * Pairs are converted to messages by the caller (two messages per pair), next to the settings read
 * that produced them, so this module never has to know what a "pair" means.
 *
 * @api-declaration
 * toPositiveInt(raw, fallback) — the parsed value when it is a positive integer, otherwise fallback
 * DEFAULT_LIVE_WINDOW_PAIRS / DEFAULT_SYNC_EVERY_PAIRS — the pre-settings defaults, in pairs
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO, no mutable module state)
 *     state_ownership: []
 *     external_io:     []
 */

export const DEFAULT_LIVE_WINDOW_PAIRS = 8; // mirrors Canonize's own default live-context buffer
export const DEFAULT_SYNC_EVERY_PAIRS = 8; // mirrors Canonize's own default sync-window size

export function toPositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
