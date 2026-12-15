/**
 * @file frontend/src/views/chat/useChatSession.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — one chat tab's active conversation, turn status and history
 * @description
 * Owns the runtime memory a chat tab cannot lose: the active session row, its transcript, the live
 * streaming buffer, the in-flight swipe/stop flags, the tool-status side channel and the durable
 * turn binding. Every effect that loads a chat, mirrors the durable projection, polls tool status
 * or sticks history to the bottom lives here, in the exact order ChatView declared it, so splitting
 * the view changed no effect ordering. It deliberately does not own the composer draft, staged
 * attachments, or per-message edit UI — those have their own owners.
 *
 * @api-declaration
 * useChatSession({ apiKey, chatId, onChatCreated, onTitleChange, setError }) — the session,
 *   transcript and live-turn state plus the status-poll, refresh and canvas handlers the send and
 *   message-action hooks call.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state/effects, HTTP reads, durable-turn browser events)
 *     state_ownership: [activeChat, messages, streaming, swipingId, localSending, stopping,
 *                       turnStatus, downloadNotice, status-poll timer, durable turn binding]
 *     external_io:     [GET /v1/chats/:id, PATCH /v1/chats/:id, GET /v1/chat/status, IRC file
 *                       downloads, durable chat-turn endpoints, browser history scroll]
 */

import { useEffect, useRef, useState } from 'react';
import { ApiError, getChat, updateChat } from '../../api/client';
import type { ChatSessionRow, ChatStep } from '../../api/types';
import type { DisplayMessage } from '../../components/chat/types';
import { useDurableChatTurn } from '../../hooks/useDurableChatTurn';
import { fromStoredMessage, type StreamingReply } from '../chatViewFormat';
import { useChatStatusPoll } from './useChatStatusPoll';

/** Steps arrive as a freshly copied list on every projection frame. Compare the fields the bubble
 *  actually renders so a text-only frame does not churn the live row just because the array is new. */
function sameSteps(a: ChatStep[] | undefined, b: ChatStep[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return (
    a.length === b.length &&
    a.every(
      (step, i) =>
        step.id === b[i]!.id &&
        step.label === b[i]!.label &&
        step.status === b[i]!.status &&
        step.durationMs === b[i]!.durationMs,
    )
  );
}

interface UseChatSessionArgs {
  apiKey: string | null;
  chatId?: string;
  onChatCreated?: (chatId: string, title: string) => void;
  onTitleChange?: (title: string) => void;
  setError: (message: string | null) => void;
  setSettingsCollapsed: (collapsed: boolean) => void;
  setMobileShowCanvas: (show: boolean) => void;
  setEditingId: (id: string | null) => void;
  setActionsVisibleId: (id: string | null) => void;
}

export function useChatSession({
  apiKey,
  chatId,
  onChatCreated,
  onTitleChange,
  setError,
  setSettingsCollapsed,
  setMobileShowCanvas,
  setEditingId,
  setActionsVisibleId,
}: UseChatSessionArgs) {
  // A turn is genuinely streamed now: POST /v1/chat/completions answers with SSE frames
  // (orchestrator/src/server/chatCompletionStream.ts) and this view renders the accumulating text in
  // a live assistant bubble until the turn ends, at which point the persisted row replaces it. A Stop
  // is the one non-error early ending — 499 or a dibbler_error{aborted:true} frame — and is handled
  // as "refresh and show what was saved", never as an error banner.
  // Active conversation state
  const [activeChat, setActiveChat] = useState<ChatSessionRow | null>(null);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  // Local setup only (createChat/updateChat, staging a turn). The real "a turn is running" answer
  // is derived below from `sending || durable.busy`, so a server-owned turn disables the composer
  // even after this tab has stopped watching it.
  const [localSending, setLocalSending] = useState(false);
  // The live assistant text for the in-flight turn, appended to as SSE deltas arrive. null whenever
  // no turn is running; the persisted row takes over after refreshActiveMessages(). During a
  // swipe/regeneration this carries targetMessageId instead of representing a new bubble.
  const [streaming, setStreaming] = useState<StreamingReply | null>(null);
  // The assistant row currently being swiped/regenerated. Swiping is a turn in every other
  // respect (Stop, status polling, disable-everything), but it must not append a second bubble or
  // count as a new send — hence its own state rather than reusing `sending`.
  const [swipingId, setSwipingId] = useState<string | null>(null);
  // True only for the Stop handshake itself (POST /v1/chat/abort in flight), not for the whole
  // turn — the composer stays usable while a reply streams, as it always did.
  const [stopping, setStopping] = useState(false);
  const {
    turnStatus,
    setTurnStatus,
    downloadNotice,
    setDownloadNotice,
    statusPollRef,
    stopStatusPoll,
    startStatusPoll,
    pollStatus,
  } = useChatStatusPoll({ apiKey });

  const historyRef = useRef<HTMLDivElement | null>(null);
  // Sticky-bottom: only auto-scroll while the user is already at the bottom, so live streaming text
  // can't yank the viewport away from someone reading further up. send() re-arms it.
  const nearBottomRef = useRef(true);
  // Set the instant Stop is pressed, so the resulting 499/aborted frame is recognized as a decision
  // even before the abort round trip returns. Reset at the start and end of every turn.
  const stopRequestedRef = useRef(false);

  // A poll must not survive this view or a chat switch. (Tabs don't normally swap chats, but the
  // chatId prop can change for the fresh-chat -> created-chat round trip below.)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => stopStatusPoll(), []);

  // The durable lane (frontend/src/lib/durableChatTurn.ts). Every persisted chat's turn is owned by
  // the server, so leaving this tab — a phone switching apps, a reload, a suspended browser — no
  // longer kills the turn. This hook only observes it and re-derives the truth on every
  // visibilitychange/online; the streaming reply below is mirrored from its live projection rather
  // than from the HTTP response body.
  const durable = useDurableChatTurn({
    chatId: activeChat?.chatId ?? chatId,
    apiKey,
    onCanonical: refreshActiveMessages,
  });

  // The single "is a turn in flight" answer everything below gates on. Deliberately includes the
  // server's view: after a reload, or after this tab stopped observing, `durable.busy` is what
  // stops the composer from sending a second turn into one that is still running.
  const sending = localSending || durable.busy;

  // Mirror the durable projection into the same `streaming` shape the live bubble already renders,
  // so the rendering path does not need a second variant. `visibleText` is the whole reply so far,
  // never a fragment (turnLiveProjection.ts), which is what makes a reconnect correct.
  useEffect(() => {
    const live = durable.live;
    if (!live) return;
    setStreaming((prev) => {
      const next = {
        content: live.visibleText,
        reasoning: live.reasoning ?? '',
        ...(live.steps && live.steps.length ? { steps: live.steps } : {}),
        ...(prev?.targetMessageId ? { targetMessageId: prev.targetMessageId } : {}),
      };
      if (
        prev &&
        prev.content === next.content &&
        prev.reasoning === next.reasoning &&
        sameSteps(prev.steps, next.steps)
      ) {
        return prev;
      }
      return next;
    });
  }, [durable.live]);

  // The durable turn has ended: the swap from live bubble to persisted row is the canonical
  // refresh the hook already ran, so all this has to do is drop the live buffer and the tool poll.
  const wasDurableBusy = useRef(false);
  useEffect(() => {
    if (durable.busy) {
      wasDurableBusy.current = true;
      // A turn that arrived with the page (a reload mid-turn, a reattach) still needs the tool
      // status poll: the worker writes it under the chat id, exactly as the synchronous path did.
      if (!statusPollRef.current && (activeChat?.chatId ?? chatId)) {
        startStatusPoll((activeChat?.chatId ?? chatId)!);
      }
      return;
    }
    if (!wasDurableBusy.current) return;
    wasDurableBusy.current = false;
    // One last read before the timer dies: a turn's final round is exactly when a download id
    // appears, and the settled turn wrote it to the side channel. A standalone entry rather than
    // the ref's, because stopStatusPoll marks that one cancelled and this read must still land.
    const finalChatId = activeChat?.chatId ?? chatId;
    stopStatusPoll();
    if (finalChatId) void pollStatus(finalChatId, { timer: 0, cancelled: false });
    setStreaming(null);
    setTurnStatus(null);
  }, [durable.busy]);

  // A durable turn's failure is reported by the server (a stored `error`), not by a thrown fetch.
  // Surfacing it here is what replaces the old "failed to reach Dibbler" banner with the actual
  // reason. A Stop or a dropped observation has no error, so neither shows a banner.
  useEffect(() => {
    if (durable.error) setError(durable.error);
  }, [durable.error]);

  // Loads the chat this tab was opened for. Guarded so the round trip through onChatCreated below
  // (parent hands the new id back as a prop) doesn't trigger a redundant refetch.
  useEffect(() => {
    stopStatusPoll();
    if (!chatId) {
      setActiveChat(null);
      setMessages([]);
      setStreaming(null);
      setSwipingId(null);
      setSettingsCollapsed(true);
      setMobileShowCanvas(false);
      setError(null);
      setEditingId(null);
      setActionsVisibleId(null);
      return;
    }
    if (activeChat?.chatId === chatId) return;
    setStreaming(null);
    setSwipingId(null);
    setEditingId(null);
    setActionsVisibleId(null);
    setMobileShowCanvas(false);
    getChat(chatId, apiKey)
      .then((detail) => {
        setActiveChat(detail.session);
        setMessages(detail.messages.map(fromStoredMessage));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'failed to load chat'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // Tells the owning tab about this chat's identity/title — once when a fresh chat first gets a
  // real id, and again any time the title changes afterward (e.g. the server's auto-title).
  useEffect(() => {
    if (!activeChat) return;
    if (activeChat.chatId !== chatId) {
      onChatCreated?.(activeChat.chatId, activeChat.title);
    } else {
      onTitleChange?.(activeChat.title);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChat]);

  useEffect(() => {
    if (!nearBottomRef.current) return;
    const history = historyRef.current;
    history?.scrollTo({ top: history.scrollHeight });
  }, [messages, sending, streaming?.content]);

  function handleHistoryScroll() {
    const history = historyRef.current;
    if (!history) return;
    // 80px of slack: a user who is one wheel notch off the bottom still gets the new text.
    nearBottomRef.current = history.scrollHeight - history.scrollTop - history.clientHeight < 80;
  }

  // Re-fetches the active chat from the server — the source of truth for real messageIds, called
  // after every mutation (send/swipe/regenerate/edit) rather than hand-constructing local state,
  // so copy/edit/delete/swipe always have a real id and current variant metadata to act on. Also
  // refreshes activeChat itself
  // (not just messages) so Canvas's canvasNoteId — which a turn may have just set server-side via
  // a tool's focusHint — shows up without a separate request.
  async function refreshActiveMessages(chatId: string) {
    const detail = await getChat(chatId, apiKey);
    setMessages(detail.messages.map(fromStoredMessage));
    setActiveChat(detail.session);
  }

  async function closeCanvas() {
    if (!activeChat) return;
    try {
      const updated = await updateChat(activeChat.chatId, { canvas_note_id: null }, apiKey);
      setActiveChat(updated);
      setMobileShowCanvas(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to close canvas');
    }
  }

  return {
    activeChat,
    setActiveChat,
    messages,
    setMessages,
    localSending,
    setLocalSending,
    streaming,
    setStreaming,
    swipingId,
    setSwipingId,
    stopping,
    setStopping,
    turnStatus,
    setTurnStatus,
    downloadNotice,
    setDownloadNotice,
    durable,
    sending,
    historyRef,
    nearBottomRef,
    stopRequestedRef,
    startStatusPoll,
    stopStatusPoll,
    handleHistoryScroll,
    refreshActiveMessages,
    closeCanvas,
  };
}
