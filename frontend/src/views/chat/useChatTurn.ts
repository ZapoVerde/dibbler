/**
 * @file frontend/src/views/chat/useChatTurn.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the send/stop orchestration and pre-chat pending settings
 * @description
 * Every function that starts, retries or stops a turn, lifted byte-for-byte from ChatView. The
 * turn's runtime state (activeChat, messages, streaming, sending) stays in useChatSession; this
 * hook only borrows it. It also owns the one piece of state that is about a *future* chat: a
 * settings patch saved before the lazily-created chat exists. No effects live here, so calling it
 * below useChatSession changed no effect ordering.
 *
 * @api-declaration
 * useChatTurn({...session, ...attachments, composerRef, ...}) — executeTurn, send, resendLastTurn,
 *   stopTurn, saveSettings.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state for pendingSettings, chat HTTP writes)
 *     state_ownership: [pendingSettings — a settings patch saved before the chat exists]
 *     external_io:     [POST /v1/chats, PATCH /v1/chats/:id, POST /v1/chat/abort, durable turn
 *                       start/stop]
 */

import { useState } from 'react';
import { abortTurn, ApiError, createChat, updateChat } from '../../api/client';
import type { ChatParams, ChatSessionRow, StagedAttachment } from '../../api/types';
import type { ChatComposerHandle } from '../../components/chat/ChatComposer';
import type { StagedFile } from '../../components/attachments/StagingBar';
import type { StagedImageFile } from '../../components/attachments/ImageStagingBar';
import type { DisplayMessage } from '../../components/chat/types';
import type { WireImage } from '../chatImageInput';
import { lastUserContent } from '../chatViewFormat';
import type { useChatSession } from './useChatSession';

interface UseChatTurnArgs {
  apiKey: string | null;
  session: ReturnType<typeof useChatSession>;
  setError: (message: string | null) => void;
  composerRef: { current: ChatComposerHandle | null };
  setComposerHasText: (hasText: boolean) => void;
  stagedFiles: StagedFile[];
  setStagedFiles: (files: StagedFile[]) => void;
  stagedImages: StagedImageFile[];
  setStagedImages: (images: StagedImageFile[]) => void;
}

export function useChatTurn({
  apiKey,
  session,
  setError,
  composerRef,
  setComposerHasText,
  stagedFiles,
  setStagedFiles,
  stagedImages,
  setStagedImages,
}: UseChatTurnArgs) {
  const {
    activeChat,
    setActiveChat,
    messages,
    setMessages,
    setStreaming,
    swipingId,
    stopping,
    setStopping,
    stopRequestedRef,
    setLocalSending,
    setTurnStatus,
    durable,
    sending,
    startStatusPoll,
    stopStatusPoll,
    nearBottomRef,
  } = session;

  // Settings rail state — collapsed by default, but (unlike the old gear-icon toggle) available
  // even before a chat exists, so a system prompt/model/tools can be set up before the first
  // message. pendingSettings holds a save made before activeChat exists; send() applies it right
  // after the lazy createChat() so the very first message already sees it.
  const [pendingSettings, setPendingSettings] = useState<{
    params?: ChatParams;
    tool_names?: string[] | null;
    prompt_stack_id?: string | null;
    folder_id?: string | null;
    title?: string;
  } | null>(null);

  /** Runs one turn against an existing chat.
   *
   *  Every persisted chat goes through the durable lane
   *  (frontend/src/lib/durableChatTurn.ts): the server accepts the turn and owns it, and this view
   *  observes its live projection. Nothing here is tied to the response body, so leaving the tab
   *  no longer ends the turn — the `durable` hook picks it back up on the next visibilitychange.
   *
   *  Outcome mapping is unchanged from the synchronous days, but now arrives as state rather than
   *  as an exception: a Stop is `label: 'Stopped'` with no error, a provider failure is
   *  `error: message`, and a completed turn is a canonical refresh that replaces the live bubble
   *  with the persisted row (all inside the durable owner). */
  async function executeTurn(
    session: ChatSessionRow,
    nextMessages: DisplayMessage[],
    attachments: StagedAttachment[] = [],
    images: WireImage[] = [],
  ) {
    const turnChatId = session.chatId;
    stopRequestedRef.current = false;
    setStreaming({ content: '', reasoning: '' });
    setTurnStatus(null);
    startStatusPoll(turnChatId);
    // The optimistic user bubble is already on screen (send() put it in `messages`); the durable
    // owner owns everything from the accept onwards.
    const started = durable.start(turnChatId, {
      content: lastUserContent(nextMessages),
      ...(attachments.length ? { attachments } : {}),
      ...(images.length ? { images } : {}),
    });
    if (!started) {
      setError('another turn is already running for this chat');
      stopStatusPoll();
    }
  }

  async function send() {
    const text = composerRef.current?.getValue().trim() ?? '';
    if ((!text && stagedFiles.length === 0 && stagedImages.length === 0) || sending || swipingId !== null) return;

    // A file/image-only send (no typed text) still needs non-empty, readable content for the
    // message that actually gets persisted — neither a file's extracted text nor an image's bytes
    // are ever stored (see attachFiles/StagedAttachment/StagedImage), so history would otherwise
    // show a blank bubble forever.
    const stagedCount = stagedFiles.length + stagedImages.length;
    const displayText =
      text ||
      (stagedImages.length > 0 && stagedFiles.length === 0
        ? `Sent ${stagedImages.length} photo${stagedImages.length === 1 ? '' : 's'}`
        : stagedFiles.length === 1 && stagedImages.length === 0
          ? `Sent ${stagedFiles[0]!.filename}`
          : `Sent ${stagedCount} file${stagedCount === 1 ? '' : 's'}`);

    setError(null);
    setLocalSending(true);
    // The optimistic bubble shows the same thumbnail the persisted row will come back with, so the
    // photo doesn't blink out between send() and refreshActiveMessages().
    const nextMessages: DisplayMessage[] = [
      ...messages,
      { role: 'user', content: displayText, thumbnails: stagedImages.map((img) => img.thumbnail) },
    ];
    setMessages(nextMessages);
    nearBottomRef.current = true;
    composerRef.current?.clear();
    setComposerHasText(false);
    // Strip the client-only id (StagingBar's key/promotion-tracking field) before it goes over
    // the wire — the server's IncomingAttachment shape doesn't know about it.
    const attachments = stagedFiles.map(({ id: _id, ...rest }) => rest);
    // Only {mimeType, base64, thumbnail} travels over the wire — the server's IncomingImage shape
    // has no filename/previewUrl field (see client.ts's chatCompletionStream). The full base64 is
    // used for this turn only; thumbnail is the one piece the server persists (30-day TTL).
    const images: WireImage[] = stagedImages.map(({ mimeType, base64, thumbnail }) => ({
      mimeType,
      base64,
      thumbnail,
    }));
    setStagedFiles([]);
    stagedImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    setStagedImages([]);
    try {
      let session = activeChat;
      if (!session) {
        session = await createChat(apiKey);
        if (pendingSettings) {
          session = await updateChat(session.chatId, pendingSettings, apiKey);
          setPendingSettings(null);
        }
        setActiveChat(session);
      }
      await executeTurn(session, nextMessages, attachments, images);
    } catch (err) {
      // Only setup (createChat/updateChat) can land here — executeTurn reports its own failures.
      setError(err instanceof ApiError ? err.message : 'failed to reach Dibbler');
    } finally {
      setLocalSending(false);
    }
  }

  /** Retries the turn whose user row is already the last message — after a Stop or a provider
   *  failure, when nothing was typed or staged since. It sends the current history with no new
   *  optimistic user row: handleChatCompletions recognizes the same trailing user message as the
   *  one already persisted, so this is a clean retry rather than a duplicate. */
  async function resendLastTurn() {
    const last = messages[messages.length - 1];
    const composerEmpty = (composerRef.current?.getValue().trim() ?? '').length === 0;
    if (
      !activeChat ||
      sending ||
      swipingId !== null ||
      last?.role !== 'user' ||
      !composerEmpty ||
      stagedFiles.length > 0 ||
      stagedImages.length > 0
    ) {
      return;
    }
    setError(null);
    setLocalSending(true);
    nearBottomRef.current = true;
    try {
      await executeTurn(activeChat, messages);
    } finally {
      setLocalSending(false);
    }
  }

  /** The Stop button. A persisted chat's turn is stopped through the durable lane, which settles
   *  the turn row as 'stopped' server-side and aborts the provider call in its worker — the same
   *  outcome the old 499 did, but it no longer depends on this tab's connection existing. A
   *  swipe/regeneration still uses the abort endpoint: regeneration has not been moved onto the
   *  durable lane yet. */
  async function stopTurn() {
    if ((!sending && swipingId === null) || !activeChat || stopping) return;
    stopRequestedRef.current = true;
    setStopping(true);
    try {
      if (durable.turn) durable.stop();
      else await abortTurn(activeChat.chatId, apiKey);
    } catch {
      // Best effort: the turn's own settlement is what actually closes it.
    } finally {
      setStopping(false);
    }
  }

  async function saveSettings(patch: {
    params?: ChatParams;
    tool_names?: string[] | null;
    prompt_stack_id?: string | null;
    folder_id?: string | null;
    title?: string;
  }) {
    if (!activeChat) {
      // No chat exists yet — stash the draft, send() applies it right after createChat().
      setPendingSettings(patch);
      return;
    }
    try {
      const updated = await updateChat(activeChat.chatId, patch, apiKey);
      setActiveChat(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save settings');
    }
  }

  return { executeTurn, send, resendLastTurn, stopTurn, saveSettings };
}
