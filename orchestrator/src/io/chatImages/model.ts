/**
 * @file orchestrator/src/io/chatImages/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — chat-image size and withdrawal arithmetic
 * @description
 * The two derivations the chat image path needs and nothing else: how many base64 characters a
 * stored byte count costs, and how many of the oldest images the replay budget drops. Both are
 * arithmetic over numbers, so they are testable without a database, a file, or a clock.
 *
 * withdrawCount mirrors OpenCode's loop: accumulate until past the trigger, then walk the cut
 * forward until back under target. The gap between the two thresholds is the prompt-cache
 * hysteresis and must not be collapsed.
 *
 * @api-declaration
 * base64Length(decodedBytes) — base64 characters a decoded byte count occupies on the wire
 * withdrawCount(sizes) — how many of the oldest images to drop once the trigger is crossed
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { IMAGE_BYTES_TARGET, IMAGE_BYTES_TRIGGER } from './types.js';

/** base64 is ASCII, so a string's length is its byte count without scanning it. */
export function base64Length(decodedBytes: number): number {
  return Math.ceil((decodedBytes * 4) / 3);
}

/** How many of the oldest images to drop so the kept payload sits under IMAGE_BYTES_TARGET once
 *  the trigger has been crossed. Mirrors OpenCode's loop: accumulate until past the trigger, then
 *  walk the cut forward until back under target. */
export function withdrawCount(sizes: readonly number[]): number {
  let total = 0;
  let cut = 0;
  for (const size of sizes) {
    total += size;
    if (total <= IMAGE_BYTES_TRIGGER) continue;
    while (total > IMAGE_BYTES_TARGET && cut < sizes.length) {
      total -= sizes[cut++]!;
    }
  }
  return cut;
}
