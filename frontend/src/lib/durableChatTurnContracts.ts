/**
 * @file frontend/src/lib/durableChatTurnContracts.ts
 * @stamp 2026-11-05
 * @architectural-role Pure Function — the shapes and predicates the durable turn owner is built on
 * @description
 * Split out of durableChatTurn.ts to keep that file inside its size budget (docs/conventions.md,
 * principles.md §10) along the fault line its preamble implies: everything here is either a
 * type or a total function over one value. No IO, no timers, no React.
 *
 * `isTerminal` is deliberately exhaustive over ChatTurn['status'] rather than a negation of
 * 'accepted' | 'running': a status added later must fail to compile here, not be silently treated
 * as still-running by a `!==` test written today.
 *
 * `toFrame` exists because the projection's snapshot (GET /:id's `live`) and its frames share every
 * field except `type`. Wrapping a snapshot as a `snapshot` frame lets the owner hold one shape and
 * feed the same reducer whichever arrived first.
 *
 * @api-declaration
 * DurableChatState, PendingTurn, DurableChatBoundaries — types.
 * isTerminalChatTurn(turn) — true for completed/failed/stopped/interrupted.
 * toLiveFrame(live, type) — the snapshot-shaped value as a ChatTurnLiveFrame.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ChatStep, ChatThumbnail, ChatTurn, ChatTurnLiveFrame } from '../api/types';

export interface DurableChatState {
  /** True while a turn is owned or observed by this object — drives the composer's disabled state. */
  busy: boolean;
  /** Short human label ("Sending…", "Generating · safe to leave", "Stopped"). */
  label: string | null;
  /** A real failure, already phrased for the user. Never set for a Stop or a dropped connection. */
  error: string | null;
  /** The turn being observed, if any. */
  turn: ChatTurn | null;
  /** The newest live frame received. */
  live: ChatTurnLiveFrame | undefined;
}

/** The exact intent a turn was submitted with, kept only so an unacknowledged submit can be
 *  retried with the same request_id. Persisted per chat (api/chatTurnStorage.ts). */
export interface PendingTurn {
  requestId: string;
  content: string;
  attachments?: unknown[];
  images?: { mimeType: string; base64: string; thumbnail?: ChatThumbnail }[];
  model?: string;
}

export interface DurableChatBoundaries {
  post: (input: {
    request_id: string;
    content: string;
    attachments?: unknown[];
    images?: PendingTurn['images'];
    model?: string;
  }) => Promise<import('../api/types').ChatTurnResponse>;
  read: (turnId: string) => Promise<import('../api/types').ChatTurnResponse>;
  active: () => Promise<import('../api/types').ChatTurnResponse>;
  stop: (turnId: string) => Promise<import('../api/types').ChatTurnResponse>;
  observe: (
    turnId: string,
    afterSeq: number | undefined,
    signal: AbortSignal,
    onFrame: (frame: ChatTurnLiveFrame) => void,
  ) => Promise<void>;
  /** Re-read the chat's canonical transcript after settlement. */
  canonical: () => Promise<void>;
  load: () => PendingTurn | null;
  store: (pending: PendingTurn | null) => void;
  state: (state: DurableChatState) => void;
  uuid: () => string;
}

export function isTerminalChatTurn(turn: ChatTurn): boolean {
  switch (turn.status) {
    case 'completed':
    case 'failed':
    case 'stopped':
    case 'interrupted':
      return true;
    case 'accepted':
    case 'running':
      return false;
  }
}

export function toLiveFrame(
  live: { seq: number; phase: string; visibleText: string; reasoning?: string; steps?: ChatStep[] },
  type: ChatTurnLiveFrame['type'],
): ChatTurnLiveFrame {
  return {
    seq: live.seq,
    phase: live.phase,
    visibleText: live.visibleText,
    type,
    ...(live.reasoning ? { reasoning: live.reasoning } : {}),
    ...(live.steps && live.steps.length ? { steps: live.steps } : {}),
  };
}
