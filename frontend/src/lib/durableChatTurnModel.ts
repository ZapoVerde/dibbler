/**
 * @file frontend/src/lib/durableChatTurnModel.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the derivations behind one durable chat turn
 * @description
 * Split out of durableChatTurn.ts to keep that file inside its size budget (docs/conventions.md,
 * principles.md §10) along the fault line its preamble implies: everything here is a total
 * function of its arguments — the retry record, the POST body, replay/merge decisions, the
 * settlement label, submit-error classification, and the state snapshot. No IO, no timers, no
 * class, no React. durableChatTurn.ts keeps the mutable turn binding and the injected boundaries.
 *
 * Two decisions live here because they are about what a value means, not about how it is sent:
 *
 *   - A frame with a lower `seq` than the one already held is a duplicate replay after a reconnect,
 *     not new text. The merge rule is a comparison, so it belongs with the other pure predicates.
 *   - A turn's terminal status maps to exactly one label/error pair. Keeping that mapping total and
 *     outside the owner means the failed / interrupted / stopped / complete wording cannot drift
 *     from the settlement path that applies it.
 *
 * `visibleText` is deliberately not handled here: the owner replaces its buffer with each frame's
 * whole reply rather than appending, which is a property of what it does with the frame, not of the
 * frame itself.
 *
 * @api-declaration
 * RECONNECT_MS — the delay before a dropped observation or a failed recovery is retried.
 * pendingForRetry(input, existing, uuid) — the pending record, reusing an old request id when there
 *   is one so a retry cannot create a second turn.
 * submitPayload(pending) — the POST body for a pending turn, omitting absent optional fields.
 * isReplayFrame(current, frame) — true when a frame is older than the one already held.
 * classifySubmitFailure(err) — the active-turn conflict (only for 409) and whether it is a 4xx
 *   rejection rather than a transport failure.
 * settleMessage(turn) — the exact label/error pair for a settled turn status.
 * toDurableChatState(busy, label, error, turn, live) — the snapshot handed to the UI boundary.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */
import type { ActiveChatTurn, ChatTurn, ChatTurnLiveFrame } from '../api/types';
import type {
  DurableChatBoundaries,
  DurableChatState,
  PendingTurn,
} from './durableChatTurnContracts';

/** How long to wait before reconnecting a dropped observation. Short enough to feel live, short
 *  enough not to hammer a server that is genuinely unreachable. */
export const RECONNECT_MS = 1_000;

export function pendingForRetry(
  input: Omit<PendingTurn, 'requestId'>,
  existing: PendingTurn | null,
  uuid: () => string,
): PendingTurn {
  // A pending record from a previous attempt keeps its request id: that is what makes the retry
  // idempotent rather than a second turn.
  const requestId = existing?.requestId ?? uuid();
  return { ...input, requestId };
}

export function submitPayload(
  pending: PendingTurn,
): Parameters<DurableChatBoundaries['post']>[0] {
  return {
    request_id: pending.requestId,
    content: pending.content,
    ...(pending.attachments ? { attachments: pending.attachments } : {}),
    ...(pending.images ? { images: pending.images } : {}),
    ...(pending.model !== undefined ? { model: pending.model } : {}),
  };
}

export function isReplayFrame(
  current: ChatTurnLiveFrame | undefined,
  frame: ChatTurnLiveFrame,
): boolean {
  // A later frame supersedes; an older seq is a duplicate replay after a reconnect.
  return !!current && frame.seq < current.seq;
}

export function classifySubmitFailure(err: unknown): {
  active: ActiveChatTurn | undefined;
  rejected: boolean;
} {
  const status = (err as { status?: number }).status;
  const active = (err as { activeTurn?: ActiveChatTurn }).activeTurn;
  // A busy chat is not a failure: the server is telling us it already has a turn, and the right
  // response is to observe that one rather than to report an error. Any other failure leaves the
  // pending record in place for `recover` to retry — including a dropped connection, which is
  // exactly the mobile case this design exists for.
  const rejected = status !== undefined && status >= 400 && status < 500;
  return { active: status === 409 ? active : undefined, rejected };
}

export function settleMessage(turn: ChatTurn | null): {
  error: string | null;
  label: string;
} {
  if (turn?.status === 'failed') {
    return { error: turn.error ?? 'the turn failed', label: 'Failed' };
  } else if (turn?.status === 'interrupted') {
    // A turn that died with the previous process is a decision the user must make, not an error
    // to retry automatically: they can resend.
    return {
      error: 'This turn was interrupted by a server restart. Send it again to retry.',
      label: 'Interrupted',
    };
  } else if (turn?.status === 'stopped') {
    return { error: null, label: 'Stopped' };
  } else {
    return { error: null, label: 'Complete' };
  }
}

export function toDurableChatState(
  busy: boolean,
  label: string | null,
  error: string | null,
  turn: ChatTurn | null,
  live: ChatTurnLiveFrame | undefined,
): DurableChatState {
  return { busy, label, error, turn, live };
}
