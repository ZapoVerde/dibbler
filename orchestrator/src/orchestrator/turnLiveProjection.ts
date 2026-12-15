/**
 * @file orchestrator/src/orchestrator/turnLiveProjection.ts
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — the transient, replayable view of a running turn
 * @description
 * The reason a durable turn can be watched from a tab that never saw its beginning. The worker
 * pushes deltas here; any number of HTTP observers read from here. Nothing in this module is
 * canonical: the reply is persisted to chat_messages by the worker, and this buffer exists only
 * so a client can render the turn while it runs, and re-render it after the socket it was reading
 * from died.
 *
 * Two properties do the real work:
 *
 * 1. Every frame carries a monotonic `seq`. An observer says where it got to (`Last-Event-ID` /
 *    `?after=`), and `subscribe` replays from there. A reconnect is therefore a continuation, not
 *    a restart — which is what makes backgrounding a mobile tab a non-event.
 *
 * 2. The buffer is bounded twice over — RECENT_LIMIT frames per turn, TURN_LIMIT turns held — and
 *    a subscription to an evicted turn reports `found: false` rather than pretending to be empty.
 *    The client's answer to that is to fall back to canonical state, which is always correct
 *    because the worker persists before it settles. An unbounded buffer would be a slow leak with
 *    a multi-megabyte tail; a silent empty replay would be a bug that looks like a blank reply.
 *
 * Text is coalesced before it is emitted. A provider that emits one token per delta would
 * otherwise produce a frame per token, each one carrying the whole `visibleText` so far — quadratic
 * in the reply length and pointless for a client that re-renders on every frame. Flushing on
 * whitespace (and on a size ceiling, and on a short timer) keeps frames proportional to words
 * rather than tokens while still feeling live.
 *
 * `discard` mirrors the wire frame of the same name (server/chatCompletionStream.ts): a round that
 * ended in tool calls had provisional text, and the visible buffer must drop it. Reasoning is
 * deliberately never discarded — it is what the model thought, not a draft of the answer.
 *
 * `steps` are the harness's record of the tool calls themselves, keyed by the provider's call id
 * so a start and its end update one entry. They ride every frame as a whole list, the same way
 * visibleText does, because a reconnecting observer needs the current trace with no merge logic.
 * Deliberately live-only: nothing here is persisted, so a settled turn's transcript shows the
 * answer and its reasoning, not a replay of actions the user already watched.
 *
 * @api-declaration
 * createTurnLiveProjection() — begin/delta/reasoning/discard/stepStart/stepEnd/phase/settle/
 *   subscribe/snapshot/forget
 *   begin(userId, chatId, turnId) — start buffering; idempotent.
 *   delta / reasoning — append (coalesced).
 *   discard — clear visible text for the turn.
 *   stepStart / stepEnd — add or update one observed tool call (TurnStep).
 *   phase — record a named stage ("running", "completed").
 *   settle(outcome) — terminal frame; the buffer stays readable for replay until evicted.
 *   subscribe(..., afterSeq, listener) — replay from afterSeq then follow live.
 *     Returns { found, close }. found=false means the buffer was evicted (or never existed) and
 *     the caller should fall back to canonical state.
 *   snapshot(...) — the current full state, for a client that joins mid-turn.
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns timers and the buffer map)
 *     state_ownership: [the bounded turnId -> LiveTurn map and its coalescing timers]
 *     external_io:     []
 */

import { log } from '../io/logger.js';
import type { TurnStep } from './streamingTurn.js';

export type TurnLiveFrameType =
  | 'snapshot'
  | 'text'
  | 'reasoning'
  | 'discard'
  | 'step'
  | 'phase'
  | 'settled'
  | 'failed';

export interface TurnLiveFrame {
  seq: number;
  type: TurnLiveFrameType;
  phase: string;
  /** The whole visible reply so far, not just the newest fragment — a replaying client needs no
   *  accumulation logic, and an evicted-then-rejoined one cannot miss a fragment it never saw. */
  visibleText: string;
  /** Provider reasoning so far. Absent until the first reasoning delta arrives. */
  reasoning?: string;
  /** Observed tool calls, oldest first. Whole list, like visibleText; absent when none ran. */
  steps?: TurnStep[];
  /** Present only on `failed`: the message the error frame carries. */
  error?: string;
}

interface LiveTurn {
  seq: number;
  phase: string;
  visibleText: string;
  pendingText: string;
  reasoningText: string;
  pendingReasoning: string;
  steps: TurnStep[];
  textTimer?: ReturnType<typeof setTimeout>;
  reasoningTimer?: ReturnType<typeof setTimeout>;
  done: boolean;
  listeners: Set<(frame: TurnLiveFrame) => void>;
  recent: TurnLiveFrame[];
}

const RECENT_LIMIT = 64;
const TURN_LIMIT = 64;
/** Flush a partial word after this long, so a slow stream still feels live. */
const FLUSH_WAIT_MS = 70;
/** Flush regardless of whitespace once this much is pending — bounds frame payload growth. */
const PENDING_MAX = 240;

const key = (userId: string, chatId: string, turnId: string) => `${userId}:${chatId}:${turnId}`;

export function createTurnLiveProjection() {
  const turns = new Map<string, LiveTurn>();

  const deliver = (turn: LiveTurn, listener: (frame: TurnLiveFrame) => void, frame: TurnLiveFrame) => {
    try {
      listener(frame);
    } catch (err) {
      // One broken observer must never take down the worker or the other observers. Dropping it
      // is the correct response: it will reconnect and replay from its own last seq.
      turn.listeners.delete(listener);
      log.warn('turn live observer failed; the worker projection continues', { error: String(err) });
    }
  };

  const emit = (
    turn: LiveTurn,
    type: TurnLiveFrameType,
    extra: { error?: string } = {},
  ): void => {
    const frame: TurnLiveFrame = {
      seq: ++turn.seq,
      type,
      phase: turn.phase,
      visibleText: turn.visibleText,
      ...(turn.reasoningText ? { reasoning: turn.reasoningText } : {}),
      // Copied: a frame held by an observer (and replayed later) must not see a step's status
      // change underneath it when stepEnd replaces that entry.
      ...(turn.steps.length ? { steps: turn.steps.map((step) => ({ ...step })) } : {}),
      ...(extra.error !== undefined ? { error: extra.error } : {}),
    };
    turn.recent.push(frame);
    if (turn.recent.length > RECENT_LIMIT) turn.recent.shift();
    for (const listener of turn.listeners) deliver(turn, listener, frame);
  };

  const flushText = (turn: LiveTurn): void => {
    if (turn.textTimer) clearTimeout(turn.textTimer);
    turn.textTimer = undefined;
    if (!turn.pendingText || turn.done) return;
    turn.visibleText += turn.pendingText;
    turn.pendingText = '';
    emit(turn, 'text');
  };

  const flushReasoning = (turn: LiveTurn): void => {
    if (turn.reasoningTimer) clearTimeout(turn.reasoningTimer);
    turn.reasoningTimer = undefined;
    if (!turn.pendingReasoning || turn.done) return;
    turn.reasoningText += turn.pendingReasoning;
    turn.pendingReasoning = '';
    emit(turn, 'reasoning');
  };

  const get = (userId: string, chatId: string, turnId: string): LiveTurn | undefined =>
    turns.get(key(userId, chatId, turnId));

  /** Evict the oldest settled turn once the map is full. An unfinished turn is never evicted:
   *  losing a running turn's buffer is precisely the bug this module exists to prevent. */
  const trim = (excluding: string): void => {
    while (turns.size > TURN_LIMIT) {
      const oldest = [...turns.entries()].find(([, turn]) => turn.done)?.[0];
      if (oldest === undefined || oldest === excluding) return;
      const old = turns.get(oldest)!;
      if (old.textTimer) clearTimeout(old.textTimer);
      if (old.reasoningTimer) clearTimeout(old.reasoningTimer);
      old.listeners.clear();
      turns.delete(oldest);
    }
  };

  return {
    begin(userId: string, chatId: string, turnId: string): void {
      const id = key(userId, chatId, turnId);
      if (turns.has(id)) return;
      turns.set(id, {
        seq: 0,
        phase: 'accepted',
        visibleText: '',
        pendingText: '',
        reasoningText: '',
        pendingReasoning: '',
        steps: [],
        done: false,
        listeners: new Set(),
        recent: [],
      });
      trim(id);
    },

    phase(userId: string, chatId: string, turnId: string, phase: string): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done) return;
      flushText(turn);
      turn.phase = phase;
      emit(turn, 'phase');
    },

    delta(userId: string, chatId: string, turnId: string, delta: string): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done || !delta) return;
      turn.pendingText += delta;
      if (/\s/.test(delta) || turn.pendingText.length >= PENDING_MAX) flushText(turn);
      else if (!turn.textTimer) turn.textTimer = setTimeout(() => flushText(turn), FLUSH_WAIT_MS);
    },

    reasoning(userId: string, chatId: string, turnId: string, delta: string): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done || !delta) return;
      turn.pendingReasoning += delta;
      if (/\s/.test(delta) || turn.pendingReasoning.length >= PENDING_MAX) flushReasoning(turn);
      else if (!turn.reasoningTimer) {
        turn.reasoningTimer = setTimeout(() => flushReasoning(turn), FLUSH_WAIT_MS);
      }
    },

    /** A tool call started. Flush the coalesced text first: a step frame carries the whole
     *  visibleText, so a pending fragment must already be in it or the step frame would briefly
     *  make the reader's reply look shorter than it was. */
    stepStart(userId: string, chatId: string, turnId: string, step: TurnStep): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done) return;
      flushText(turn);
      flushReasoning(turn);
      const running: TurnStep = { id: step.id, label: step.label, status: 'running' };
      const index = turn.steps.findIndex((existing) => existing.id === step.id);
      if (index >= 0) turn.steps[index] = running;
      else turn.steps.push(running);
      emit(turn, 'step');
    },

    /** The same tool call finished. The id is what joins the two halves; an end with no matching
     *  start is still recorded rather than dropped, so a trace can never silently lose work. */
    stepEnd(userId: string, chatId: string, turnId: string, step: TurnStep): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done) return;
      flushText(turn);
      flushReasoning(turn);
      const index = turn.steps.findIndex((existing) => existing.id === step.id);
      if (index >= 0) turn.steps[index] = { ...step };
      else turn.steps.push({ ...step });
      emit(turn, 'step');
    },

    /** A round ended in tool calls: its text was provisional. Flush first so the clear is not
     *  followed by a stale pending fragment being appended to an empty buffer. */
    discard(userId: string, chatId: string, turnId: string): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done) return;
      if (turn.textTimer) clearTimeout(turn.textTimer);
      turn.textTimer = undefined;
      turn.pendingText = '';
      turn.visibleText = '';
      emit(turn, 'discard');
    },

    settle(
      userId: string,
      chatId: string,
      turnId: string,
      outcome: 'completed' | 'failed' | 'stopped' | 'interrupted',
      error?: string,
    ): void {
      const turn = get(userId, chatId, turnId);
      if (!turn || turn.done) return;
      flushText(turn);
      flushReasoning(turn);
      turn.done = true;
      turn.phase = outcome;
      emit(turn, outcome === 'completed' ? 'settled' : 'failed', error === undefined ? {} : { error });
      // No need to hold the observer set open: every listener has its terminal frame now.
      turn.listeners.clear();
    },

    subscribe(
      userId: string,
      chatId: string,
      turnId: string,
      afterSeq: number | undefined,
      listener: (frame: TurnLiveFrame) => void,
    ): { found: boolean; close(): void } {
      const turn = get(userId, chatId, turnId);
      if (!turn) return { found: false, close() {} };

      const oldest = turn.recent[0]?.seq ?? turn.seq + 1;
      // A client asking from before the oldest buffered frame cannot be continued; a snapshot of
      // the current state is the honest answer, and the client treats it as a full replace.
      const missed = afterSeq !== undefined && afterSeq < oldest - 1;
      if (afterSeq === undefined || missed) {
        deliver(turn, listener, {
          seq: turn.seq,
          type: 'snapshot',
          phase: turn.phase,
          visibleText: turn.visibleText,
          ...(turn.reasoningText ? { reasoning: turn.reasoningText } : {}),
          ...(turn.steps.length ? { steps: turn.steps.map((step) => ({ ...step })) } : {}),
        });
      } else {
        for (const frame of turn.recent) if (frame.seq > afterSeq) deliver(turn, listener, frame);
      }

      if (turn.done) return { found: true, close() {} };
      turn.listeners.add(listener);
      return {
        found: true,
        close() {
          turn.listeners.delete(listener);
        },
      };
    },

    /** Read-only state, for a poll that cannot or does not want a stream. */
    snapshot(
      userId: string,
      chatId: string,
      turnId: string,
    ): { seq: number; phase: string; visibleText: string; reasoning?: string; steps?: TurnStep[] } | undefined {
      const turn = get(userId, chatId, turnId);
      if (!turn) return undefined;
      return {
        seq: turn.seq,
        phase: turn.phase,
        visibleText: turn.visibleText,
        ...(turn.reasoningText ? { reasoning: turn.reasoningText } : {}),
        ...(turn.steps.length ? { steps: turn.steps.map((step) => ({ ...step })) } : {}),
      };
    },
  };
}

export type TurnLiveProjection = ReturnType<typeof createTurnLiveProjection>;
