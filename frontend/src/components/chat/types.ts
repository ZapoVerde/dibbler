/**
 * @file frontend/src/components/chat/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the display shapes shared by ChatView and the chat components
 * @description
 * ChatView owns the conversation lifecycle, but a presentational component should not have to
 * import a type from a view. `DisplayMessage` is the view's per-message rendering shape (a
 * persisted StoredChatMessage plus the client-only fields a pending/optimistic row needs), and
 * `LiveMessageState` is the accumulating text a streaming row overlays on it. Both live here so
 * ChatView and ChatMessageRow depend on a neutral module rather than on each other. This file has
 * no runtime exports.
 *
 * @api-declaration
 *   DisplayMessage — one bubble's display data.
 *   LiveMessageState — the live content/reasoning/steps/status of a streaming row.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatStep, ChatThumbnail } from '../../api/types';

export interface DisplayMessage {
  /** Absent only during the brief optimistic window before getChat returns a real id. */
  messageId?: string;
  role: 'user' | 'assistant';
  content: string;
  /** Persisted previews (or the just-staged ones before the refetch lands). Display-only:
   *  toWireMessages deliberately drops this field, since a turn's ChatMessage carries only
   *  role/content. */
  thumbnails?: ChatThumbnail[];
  /** Provider-native thinking text for an assistant reply — shown in the collapsible reasoning
   *  block above the answer, never mixed into its content. */
  reasoning?: string;
  /** Variant metadata for a regenerated/edited reply; absent on a canonical message. */
  swipes?: { index: number; count: number };
  activeSwipeId?: string;
}

/** The live half of a streaming row: for a swipe/regeneration target, ChatView keeps this separate
 *  from the persisted message so the row can render the accumulating variant in place. `status` is
 *  the server's current tool description (null between rounds), shown only before the first token;
 *  `steps` is the observed tool-call trace, live-only and absent once the turn settles. */
export interface LiveMessageState {
  content: string;
  reasoning: string;
  status: string | null;
  steps?: ChatStep[];
}
