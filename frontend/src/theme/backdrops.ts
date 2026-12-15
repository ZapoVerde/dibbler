/**
 * @file frontend/src/theme/backdrops.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the closed catalogue of chat backdrops
 * @description
 * A backdrop is **data**, not a component and not CSS supplied by a caller. The catalogue is a
 * closed list of ids; `theme/backdrops.css` defines one palette per id from the existing theme
 * tokens, and `ChatBackdrop` paints the id it is given. That is deliberately the same shape a
 * future theme package would supply: an id and a token-derived palette, validated at build time,
 * never arbitrary CSS or a provider URL.
 *
 * Adding one is a two-file edit: an entry here and a `.chat-backdrop--<id>` rule in
 * `backdrops.css`. `verify-chat-backdrop.mjs` fails if the two lists drift.
 *
 * @api-declaration
 *   CHAT_BACKDROPS — the closed list of { id, label, hint }
 *   ChatBackdropId — the union of those ids
 *   isChatBackdropId(value) — narrows a stored string to one of them
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export const CHAT_BACKDROPS = [
  { id: 'dawn', label: 'Dawn', hint: 'Warm amber and rose' },
  { id: 'meadow', label: 'Meadow', hint: 'Green and teal' },
  { id: 'fjord', label: 'Fjord', hint: 'Cool blue and indigo' },
  { id: 'dusk', label: 'Dusk', hint: 'Violet and teal' },
  { id: 'ember', label: 'Ember', hint: 'Deep red and amber' },
  { id: 'paper', label: 'Paper', hint: 'Quiet neutral' },
] as const;

export type ChatBackdropId = (typeof CHAT_BACKDROPS)[number]['id'];

export function isChatBackdropId(value: string): value is ChatBackdropId {
  return CHAT_BACKDROPS.some((backdrop) => backdrop.id === value);
}
