/**
 * @file frontend/src/lib/durableChatTurnObserver.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — the live observation loop for one durable chat turn
 * @description
 * Split out of durableChatTurn.ts to keep that file inside its size budget (docs/conventions.md,
 * principles.md §10) along the fault line its preamble implies: this file owns the observer
 * controller and the reconnect loop, while the durable turn keeps the turn binding and decides
 * what a frame means for its own state.
 *
 * A dropped observation is expected (a backgrounded mobile tab), so the loop reconnects with the
 * last accepted `seq` and lets the server replay what was missed. The loop stops on an abort, when
 * the turn no longer owns this epoch, or once the newest frame is terminal. It never creates a
 * turn and never settles one: the host callback does that, because settlement touches the turn's
 * state rather than the observation.
 *
 * `live` is read through the host rather than cached here: the turn is the single owner of the
 * newest frame, so a reconnect after a snapshot can never resume from a stale local copy.
 *
 * @api-declaration
 * ObservationHost — owns(epoch), live() and onFrame(frame), supplied by the durable turn.
 * SettlementHost — owns(epoch) and settle(epoch, turn), supplied by the durable turn.
 * watchTurn(epoch, turnId, io, host) — starts the loop and returns the controller that aborts it.
 * finishTurn(epoch, turnId, io, host) — re-reads the record after a terminal frame and settles it.
 *
 * @contract
 *   assertions:
 *     purity:          impure (observation HTTP via the injected boundary, timers)
 *     state_ownership: [the observation controller and its reconnect loop]
 *     external_io:     [injected turn observation boundary]
 */
import type { ChatTurn, ChatTurnLiveFrame } from '../api/types';
import type { DurableChatBoundaries } from './durableChatTurnContracts';
import { isReplayFrame, RECONNECT_MS } from './durableChatTurnModel';

export interface ObservationHost {
  owns: (epoch: number) => boolean;
  live: () => ChatTurnLiveFrame | undefined;
  onFrame: (frame: ChatTurnLiveFrame) => void;
}

export interface SettlementHost {
  owns: (epoch: number) => boolean;
  settle: (epoch: number, turn: ChatTurn | null) => Promise<void>;
}

export function watchTurn(
  epoch: number,
  turnId: string,
  io: Pick<DurableChatBoundaries, 'observe'>,
  host: ObservationHost,
): AbortController {
  const controller = new AbortController();
  void (async () => {
    while (host.owns(epoch) && !controller.signal.aborted) {
      try {
        await io.observe(turnId, host.live()?.seq, controller.signal, (frame) => {
          if (!host.owns(epoch)) return;
          if (isReplayFrame(host.live(), frame)) return;
          host.onFrame(frame);
        });
        const live = host.live();
        if (live?.type === 'settled' || live?.type === 'failed') return;
      } catch (err) {
        if (controller.signal.aborted || !host.owns(epoch)) return;
        // A dropped observation is expected (a backgrounded mobile tab). Reconnect; the server's
        // buffer replays whatever was missed.
        console.warn('[chat-turn] live observation dropped; reconnecting', err);
      }
      if (!host.owns(epoch)) return;
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
    }
  })();
  return controller;
}

export async function finishTurn(
  epoch: number,
  turnId: string,
  io: Pick<DurableChatBoundaries, 'read'>,
  host: SettlementHost,
): Promise<void> {
  try {
    const response = await io.read(turnId);
    if (host.owns(epoch)) await host.settle(epoch, response.turn);
  } catch (err) {
    if (!host.owns(epoch)) return;
    console.warn('[chat-turn] could not read the settled turn; keeping the live text', err);
  }
}
