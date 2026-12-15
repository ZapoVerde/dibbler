/**
 * @file frontend/src/hooks/useDurableChatTurn.ts
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — React binding for the durable chat turn
 * @description
 * Owns only the binding: one DurableChatTurn per chat, its React snapshot, and the browser events
 * that tell it whether this tab is visible. It never owns transcript state — the canonical refresh
 * goes through the caller's `onCanonical` — and it never decides what a turn failure means.
 *
 * Owners are created lazily, not just in an effect, because of a real ordering problem in the
 * view: a first message creates its chat and submits in the same async step, so the `chatId` prop
 * has not re-rendered yet when the submit happens. `start(chatId, …)` therefore builds the owner
 * for that id on demand; the effect only ensures the *current* chat has one for recovery.
 *
 * The visibility wiring is the point. `visibilitychange` and `online` both call `recover()`, which
 * re-derives the truth from the server. That is what makes "I switched to another app on my phone"
 * a non-event: the turn kept running, and on return this hook reattaches to it (or picks up its
 * finished reply) instead of showing a dead connection.
 *
 * @api-declaration
 * useDurableChatTurn({ chatId, apiKey, onCanonical }) —
 *   DurableChatState plus `start(chatId, input)`, `stop()`, and the owner ref.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React lifecycle, browser visibility events)
 *     state_ownership: [the chatId -> DurableChatTurn map and the React snapshot]
 *     external_io:     [durable turn HTTP wrappers, localStorage, browser visibility events]
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DurableChatTurn, type DurableChatState } from '../lib/durableChatTurn';
import { observeChatTurn, postChatTurn, readActiveChatTurn, readChatTurn, stopChatTurn } from '../api/chatTurns';
import type { ChatThumbnail, ChatTurnInput } from '../api/types';

const STORAGE_PREFIX = 'dibbler_chat_pending:';

interface PendingRecord {
  requestId: string;
  content: string;
  attachments?: unknown[];
  images?: { mimeType: string; base64: string; thumbnail?: ChatThumbnail }[];
  model?: string;
}

function loadPending(chatId: string): PendingRecord | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + chatId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingRecord;
    // Only an exact UUID is safe to replay — anything else is corrupt storage, and retrying a
    // garbage id would fail forever instead of letting the server's /active answer.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed?.requestId ?? '')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function storePending(chatId: string, pending: PendingRecord | null): void {
  if (pending === null) {
    localStorage.removeItem(STORAGE_PREFIX + chatId);
    return;
  }
  try {
    localStorage.setItem(STORAGE_PREFIX + chatId, JSON.stringify(pending));
  } catch (err) {
    // Quota (a turn carrying several images). Not fatal: once the server has accepted the turn it
    // dedupes by request_id, so only a retry of an *unaccepted* turn loses its idempotency.
    console.warn('[chat-turn] could not persist the pending turn', err);
  }
}

const EMPTY_STATE: DurableChatState = { busy: false, label: null, error: null, turn: null, live: undefined };

export interface StartTurnInput {
  content: string;
  attachments?: unknown[];
  images?: { mimeType: string; base64: string; thumbnail?: ChatThumbnail }[];
  model?: string;
}

export function useDurableChatTurn({
  chatId,
  apiKey,
  onCanonical,
}: {
  chatId: string | undefined;
  apiKey: string | null;
  onCanonical: (chatId: string) => Promise<void>;
}) {
  const [state, setState] = useState<DurableChatState>(EMPTY_STATE);
  const owners = useRef(new Map<string, DurableChatTurn>());
  const canonical = useRef(onCanonical);
  canonical.current = onCanonical;

  /** Build (once) the owner for a chat. Safe to call from an event handler, not just an effect. */
  const ensureOwner = useCallback(
    (id: string): DurableChatTurn => {
      const existing = owners.current.get(id);
      if (existing) return existing;
      const turn = new DurableChatTurn({
        post: (input: ChatTurnInput) => postChatTurn({ ...input, chat_id: id }, apiKey),
        read: (turnId) => readChatTurn(id, turnId, apiKey),
        active: () => readActiveChatTurn(id, apiKey),
        stop: (turnId) => stopChatTurn(id, turnId, apiKey),
        observe: (turnId, afterSeq, signal, onFrame) =>
          observeChatTurn(id, turnId, apiKey, afterSeq, signal, onFrame),
        canonical: () => canonical.current(id),
        load: () => loadPending(id),
        store: (pending) => storePending(id, pending),
        state: (next) => {
          // Only the chat this view is showing may drive the rendered state: a background owner
          // for a chat that was switched away from must not paint its buffer over this one.
          if (owners.current.get(id) !== turn) return;
          if (id !== currentChatId.current) return;
          setState(next);
        },
        uuid: () => crypto.randomUUID(),
      });
      owners.current.set(id, turn);
      return turn;
    },
    [apiKey],
  );

  const currentChatId = useRef<string | undefined>(chatId);
  currentChatId.current = chatId;

  // Rebind visibility to whichever chat is on screen, and detach the others.
  useEffect(() => {
    if (!chatId) {
      setState(EMPTY_STATE);
      return;
    }
    const existed = owners.current.has(chatId);
    const turn = ensureOwner(chatId);
    const sync = () => {
      for (const [id, owner] of owners.current) {
        owner.visibility(id === chatId && document.visibilityState === 'visible');
      }
    };
    sync();
    // Reset the rendered snapshot only when this is a genuinely different chat. A fresh chat's
    // first send creates its owner and submits *before* this effect runs (the id arrives via
    // onChatCreated), so wiping state here would blank a turn that is already in flight.
    if (!existed) setState(EMPTY_STATE);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
      turn.detach();
    };
  }, [chatId, ensureOwner]);

  const start = useCallback(
    (id: string, input: StartTurnInput): boolean => {
      const turn = ensureOwner(id);
      // `start` refuses while hidden, and this is a submit from a visible tab. `activate` rather
      // than `visibility(true)` deliberately: the latter would fire a `recover()` that races this
      // submit's own accept and could re-submit the same pending record.
      turn.activate();
      return turn.start(input);
    },
    [ensureOwner],
  );

  const stop = useCallback(() => {
    for (const owner of owners.current.values()) owner.stop();
  }, []);

  const recover = useCallback(() => {
    if (!chatId) return;
    void ensureOwner(chatId).recover();
  }, [chatId, ensureOwner]);

  return { ...state, start, stop, recover };
}
