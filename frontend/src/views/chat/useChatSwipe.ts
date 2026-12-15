/**
 * @file frontend/src/views/chat/useChatSwipe.ts
 * @stamp 2026-11-09
 * @architectural-role Orchestrator — runs one swipe/regeneration against the chat's tail reply
 * @description
 * The tail-guard, streaming callbacks and refresh loop for prev/next/regenerate, lifted verbatim
 * from ChatView. It owns no state of its own: the swipe flags and live buffer stay in
 * useChatSession, and this hook sequences the API call, the status poll and the canonical refresh.
 * Kept apart from the send/stop hook because a swipe is a turn in every respect except that it
 * writes over an existing row instead of appending one.
 *
 * @api-declaration
 * useChatSwipe({...session, apiKey}) — swipe(messageId, direction), regenerate(messageId).
 *
 * @contract
 *   assertions:
 *     purity:          impure (chat write HTTP, status polling)
 *     state_ownership: []
 *     external_io:     [POST /v1/chats/:id/messages/:id/swipe, GET /v1/chat/status]
 */

import { ApiError, swipeMessage } from '../../api/client';
import type { SwipeDirection } from '../../api/types';
import type { useChatSession } from './useChatSession';

interface UseChatSwipeArgs {
  apiKey: string | null;
  session: ReturnType<typeof useChatSession>;
  setError: (message: string | null) => void;
}

export function useChatSwipe({ apiKey, session, setError }: UseChatSwipeArgs) {
  const {
    activeChat,
    messages,
    sending,
    swipingId,
    setSwipingId,
    setStreaming,
    setTurnStatus,
    stopRequestedRef,
    startStatusPoll,
    stopStatusPoll,
    refreshActiveMessages,
  } = session;

  /** One swipe/regeneration against the chat's tail assistant reply.
   *
   *  The server owns variant semantics: `prev`/`next` switch between stored variants (`next` at
   *  the newest one regenerates), and `regenerate` always asks for a new one. This function only
   *  guards the same tail rule the routes enforce, renders the stream into the target row in
   *  place, and refreshes afterwards so the row's content and [n/N] metadata both come from the
   *  persisted truth.
   *
   *  `needs_regenerate` should already be folded into `next` server-side, but the client still
   *  handles it explicitly by falling through to a regeneration request, so an older/partial
   *  server can't leave the arrow dead. A Stop (499 / aborted frame) refreshes and shows no
   *  banner — the old active variant is untouched server-side, which is exactly what "stopped"
   *  should look like. */
  async function swipe(messageId: string, direction: SwipeDirection) {
    const target = messages[messages.length - 1];
    if (!activeChat || sending || swipingId !== null) return;
    if (!target || target.role !== 'assistant' || target.messageId !== messageId) return;

    setError(null);
    setSwipingId(messageId);
    setStreaming({ content: '', reasoning: '', targetMessageId: messageId });
    setTurnStatus(null);
    stopRequestedRef.current = false;
    startStatusPoll(activeChat.chatId);

    const callbacks = {
      onDelta: (delta: string) =>
        setStreaming((prev) =>
          prev?.targetMessageId === messageId ? { ...prev, content: prev.content + delta } : prev,
        ),
      onReasoningDelta: (delta: string) =>
        setStreaming((prev) =>
          prev?.targetMessageId === messageId ? { ...prev, reasoning: prev.reasoning + delta } : prev,
        ),
      // A round that ended in tool calls: its text was provisional, its thoughts were not.
      onDiscard: () => setStreaming((prev) => (prev ? { ...prev, content: '' } : prev)),
    };

    try {
      let effectiveDirection = direction;
      for (;;) {
        const result = await swipeMessage(activeChat.chatId, messageId, effectiveDirection, apiKey, callbacks);

        if (result.kind === 'status') {
          if (result.status === 'needs_regenerate' && effectiveDirection !== 'regenerate') {
            effectiveDirection = 'regenerate';
            // The switch attempt wrote no text; start the regeneration's live buffer clean.
            setStreaming({ content: '', reasoning: '', targetMessageId: messageId });
            continue;
          }
          // no_earlier_swipe is an ordinary "there is nothing that way" — nothing changed, so
          // there is nothing to report and no refresh worth doing.
          break;
        }

        if (result.kind === 'streamed') {
          if (!result.aborted && !stopRequestedRef.current && result.error) setError(result.error);
        }
        // Both a variant switch ({message}) and a finished/stopped stream need the persisted row:
        // content, reasoning and swipe metadata all live there.
        await refreshActiveMessages(activeChat.chatId);
        break;
      }
    } catch (err) {
      // swipeMessage maps a 499 to an aborted streamed result, but keep this guard for the same
      // race the turn path handles: a Stop is never an error banner.
      if (!(err instanceof ApiError && err.status === 499)) {
        setError(err instanceof ApiError ? err.message : 'failed to swipe message');
      }
      await refreshActiveMessages(activeChat.chatId).catch(() => {});
    } finally {
      stopStatusPoll();
      stopRequestedRef.current = false;
      setSwipingId(null);
      setStreaming(null);
      setTurnStatus(null);
    }
  }

  /** Regenerate is just a swipe that always asks for a new variant. */
  function regenerate(messageId: string) {
    void swipe(messageId, 'regenerate');
  }

  return { swipe, regenerate };
}
