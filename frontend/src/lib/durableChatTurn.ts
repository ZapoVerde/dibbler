/**
 * @file frontend/src/lib/durableChatTurn.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — one browser's view of a server-owned chat turn
 * @description
 * The client half of the durable lane, and the piece that makes "safe to leave" true. A turn is
 * submitted once, acknowledged with its id, and then *observed*. Nothing here owns the turn: this
 * object can be destroyed at any moment (tab closed, app suspended) and the turn keeps running on
 * the server. Creating a new one and calling `recover()` reattaches to it.
 *
 * Three things are deliberately separate, because conflating them is what broke the old path:
 *
 *   - `submit` is the only call that creates a turn. It retries with the *same* request_id, so a
 *     lost acknowledgement cannot produce a second turn.
 *   - `observe` is a read. Its AbortController aborts the HTTP stream, never the turn. Losing the
 *     stream is expected on a mobile browser and is handled by reconnecting from the last `seq`.
 *   - `recover` asks the server what is actually happening. This is what runs on every
 *     visibilitychange/online event, and it is why returning to the tab shows the right thing
 *     whether the turn is running, finished, failed, or was interrupted by a restart.
 *
 * `visibleText` from a frame is the whole reply so far, not a fragment, so this module replaces its
 * buffer rather than appending. A `discard` frame means the round that just streamed ended in tool
 * calls: the visible text was provisional and is cleared, reasoning is kept; the server clears its
 * own projection too, so the two agree. The replay/merge rule, terminal wording, reconnect loop and
 * pending retry record live in durableChatTurnModel/Observer/Pending.ts.
 *
 * @api-declaration
 * DurableChatTurn — start/stop/recover/visibility/activate/detach with injected IO boundaries;
 * re-exports DurableChatState.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP + storage via the injected boundaries)
 *     state_ownership: [the observed turn, the live frame, the observer controller]
 *     external_io:     [injected turn API and pending storage]
 */

import type { ChatTurn, ChatTurnLiveFrame, ChatTurnResponse } from '../api/types';
import {
  isTerminalChatTurn as isTerminal,
  toLiveFrame as toFrame,
  type DurableChatBoundaries,
  type PendingTurn,
} from './durableChatTurnContracts';
import {
  classifySubmitFailure,
  RECONNECT_MS,
  settleMessage,
  submitPayload,
  toDurableChatState,
} from './durableChatTurnModel';
import { finishTurn, watchTurn } from './durableChatTurnObserver';
import { PendingTurnSlot } from './durableChatTurnPending';

export type { DurableChatState, PendingTurn, DurableChatBoundaries } from './durableChatTurnContracts';

export class DurableChatTurn {
  private epoch = 0;
  private visible = false;
  private pending: PendingTurnSlot;
  private turn: ChatTurn | null = null;
  private live: ChatTurnLiveFrame | undefined;
  private observer: AbortController | undefined;
  private busy = false;
  private label: string | null = null;
  private error: string | null = null;

  constructor(private readonly io: DurableChatBoundaries) {
    this.pending = new PendingTurnSlot(io);
  }

  /** A guard for async continuations: false once a newer epoch owns this object, or once busy has
   *  been released (a completed turn must not let a stale continuation re-render over it). */
  guard(): () => boolean {
    const epoch = this.epoch;
    return () => this.visible && this.epoch === epoch && !this.busy;
  }

  private owns(epoch: number): boolean {
    return this.visible && this.epoch === epoch;
  }

  private emit(): void {
    this.io.state(toDurableChatState(this.busy, this.label, this.error, this.turn, this.live));
  }

  private retire(): void {
    this.epoch++;
    this.observer?.abort();
    this.observer = undefined;
  }

  /** Show/hide. Every hide detaches the observer; every show re-derives the truth from the server.
   *  Bound to visibilitychange and online in the hook. */
  visibility(visible: boolean): void {
    this.retire();
    this.visible = visible;
    if (visible) void this.recover();
  }

  /** Mark this owner as the one on screen *without* re-deriving from the server. Used just before a
   *  submit: `visibility(true)` would fire a `recover()` that races the submit's own accept and
   *  could resubmit the same pending record. */
  activate(): void {
    this.retire();
    this.visible = true;
  }

  detach(): void {
    this.retire();
    this.visible = false;
  }

  /** Submit one turn. Returns false when this object is not allowed to (hidden, or already busy). */
  start(input: Omit<PendingTurn, 'requestId'>): boolean {
    if (!this.visible || this.busy) return false;
    this.retire();
    const epoch = this.epoch;
    const pending = this.pending.begin(input);
    this.turn = null;
    this.live = undefined;
    this.error = null;
    this.busy = true;
    this.label = 'Sending…';
    this.emit();
    void this.submit(epoch, pending);
    return true;
  }

  private async submit(epoch: number, pending: PendingTurn): Promise<void> {
    try {
      const response = await this.io.post(submitPayload(pending));
      if (!this.owns(epoch)) return;
      await this.attach(epoch, response);
    } catch (err) {
      if (!this.owns(epoch)) return;
      const { active, rejected } = classifySubmitFailure(err);
      // A busy chat is not a failure: the server is telling us it already has a turn, and the
      // right response is to observe that one rather than to report an error.
      if (active) {
        this.turn = active;
        this.pending.clear();
        this.busy = true;
        this.label = 'Generating · safe to leave';
        this.emit();
        this.watch(epoch, active.turnId);
        return;
      }
      // Any other failure leaves the pending record in place for `recover` to retry — including a
      // dropped connection, which is exactly the mobile case this design exists for.
      this.busy = false;
      this.error = rejected ? `The turn was rejected: ${(err as Error).message}` : null;
      this.label = rejected ? 'Rejected' : 'Reconnecting…';
      this.emit();
      if (!rejected) this.scheduleReconnect(epoch);
    }
  }

  private async attach(epoch: number, response: ChatTurnResponse): Promise<void> {
    if (!this.owns(epoch) || !response.turn) return;
    this.turn = response.turn;
    // Accepted (202) or a replayed record (200): either way this object no longer needs the retry
    // payload, because the server has the intent and dedupes on request_id from here.
    this.pending.clear();

    if (isTerminal(response.turn)) {
      await this.settle(epoch, response.turn);
      return;
    }
    if (response.live) this.live = toFrame(response.live, 'snapshot');
    this.busy = true;
    this.label = 'Generating · safe to leave';
    this.emit();
    this.watch(epoch, response.turn.turnId);
  }

  private watch(epoch: number, turnId: string): void {
    if (!this.owns(epoch)) return;
    this.observer?.abort();
    this.observer = watchTurn(epoch, turnId, this.io, {
      owns: (ownerEpoch) => this.owns(ownerEpoch),
      live: () => this.live,
      onFrame: (frame) => {
        this.live = frame;
        this.label = 'Generating · safe to leave';
        this.emit();
        if (frame.type === 'settled' || frame.type === 'failed') void this.finish(epoch, turnId);
      },
    });
  }

  private async finish(epoch: number, turnId: string): Promise<void> {
    await finishTurn(epoch, turnId, this.io, {
      owns: (ownerEpoch) => this.owns(ownerEpoch),
      settle: (ownerEpoch, turn) => this.settle(ownerEpoch, turn),
    });
  }

  private async settle(epoch: number, turn: ChatTurn | null): Promise<void> {
    this.turn = turn;
    this.observer?.abort();
    this.observer = undefined;
    this.busy = false;
    this.pending.clear();
    // Canonical first, so the UI swaps the live buffer for the persisted row in one step (exactly
    // what the synchronous path did after its stream ended).
    await this.io.canonical().catch(() => {});
    if (!this.owns(epoch)) return;
    const { error, label } = settleMessage(turn);
    this.error = error;
    this.label = label;
    this.live = undefined;
    this.emit();
  }

  /** Stop. Aborts the observation first so nothing new renders, then tells the server. The server
   *  aborts the provider call; a failed acknowledgement is survivable because a replacement turn
   *  supersedes this one. */
  stop(): void {
    const turnId = this.turn?.turnId;
    if (!turnId) return;
    this.retire();
    this.busy = false;
    this.label = 'Stopped';
    this.live = undefined;
    this.emit();
    void this.io.stop(turnId).then(() => this.io.canonical())
      .catch((err) => console.warn('[chat-turn] stop acknowledgement failed', err));
  }

  /** Ask the server what is happening. Runs on mount and on every visibility/online change.
   *
   *  Order matters: a remembered turn id is checked first (a reload mid-turn), then the chat's
   *  active turn (a turn this browser never saw acknowledged), and only then is a pending submit
   *  retried. The canonical refresh at the end covers the case where the turn finished while the
   *  browser was away — the common one on a phone. */
  async recover(): Promise<void> {
    if (!this.visible) return;
    this.retire();
    const epoch = this.epoch;
    this.pending.reload();

    try {
      const remembered = this.turn && !isTerminal(this.turn) ? this.turn.turnId : undefined;
      if (remembered) {
        this.busy = true;
        this.label = 'Reconnecting…';
        this.emit();
        const response = await this.io.read(remembered);
        if (!this.owns(epoch)) return;
        if (response.turn && isTerminal(response.turn)) {
          await this.settle(epoch, response.turn);
        } else {
          await this.attach(epoch, response);
        }
        return;
      }

      const active = await this.io.active();
      if (!this.owns(epoch)) return;
      if (active.turn) {
        this.busy = true;
        this.label = 'Generating · safe to leave';
        this.emit();
        await this.attach(epoch, active);
        return;
      }

      const pending = this.pending.get();
      if (pending) {
        this.busy = true;
        this.label = 'Sending…';
        this.emit();
        await this.submit(epoch, pending);
        return;
      }

      // Nothing running and nothing owed: refresh so a turn that completed while this tab was
      // hidden shows its persisted reply.
      await this.io.canonical().catch(() => {});
      if (!this.owns(epoch)) return;
      this.busy = false;
      this.label = null;
      this.emit();
    } catch (err) {
      if (!this.owns(epoch)) return;
      // A failed recovery is not a turn failure — the stream (or the next visibility change) will
      // answer. Leave any live text on screen and try again.
      console.warn('[chat-turn] recovery failed; will retry on the next visibility change', err);
      this.scheduleReconnect(epoch);
    }
  }

  private scheduleReconnect(epoch: number): void {
    setTimeout(() => {
      if (this.owns(epoch)) void this.recover();
    }, RECONNECT_MS);
  }
}
