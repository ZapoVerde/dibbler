/**
 * @file frontend/src/views/chat/useChatMessageActions.ts
 * @stamp 2026-11-16
 * @architectural-role Orchestrator — per-message edit, delete, fork, copy and archive actions
 * @description
 * The message-level mutations lifted verbatim from ChatView. It owns no state: the edit draft,
 * copied flag and reasoning disclosures stay in ChatView (the chat-switch effect has to reset
 * them), and this hook only sequences the API calls, the canonical refresh and the optimistic
 * list updates. A Stop or an in-flight turn is never interrupted by one of these — every entry
 * point checks the same `sending || swiping` guard.
 *
 * @api-declaration
 * useChatMessageActions({...}) — handleToggleReasoning, startEdit, cancelEdit, saveEdit,
 *   removeMessage, removeFrom, forkFrom, archiveCurrentChat, copyMessage.
 *
 * @contract
 *   assertions:
 *     purity:          impure (chat write HTTP, clipboard, confirm/prompt dialogs)
 *     state_ownership: []
 *     external_io:     [PATCH/DELETE chat message endpoints, POST fork/archive, clipboard,
 *                       confirm dialog, toast store]
 */

import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { ApiError, archiveChat, deleteMessage, editMessageContent, forkChat, truncateMessagesFrom } from '../../api/client';
import type { ChatSessionRow } from '../../api/types';
import type { DisplayMessage } from '../../components/chat/types';
import { confirmDialog, showToast } from '../../ui';
import type { useChatSession } from './useChatSession';

interface UseChatMessageActionsArgs {
  apiKey: string | null;
  session: ReturnType<typeof useChatSession>;
  setError: (message: string | null) => void;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
  editDraft: string;
  setEditDraft: (draft: string) => void;
  setCopiedId: Dispatch<SetStateAction<string | null>>;
  setOpenReasoningKeys: Dispatch<SetStateAction<Set<string>>>;
  executeTurn: (
    session: ChatSessionRow,
    nextMessages: DisplayMessage[],
  ) => Promise<void>;
  onOpenChat?: (chatId: string, title?: string) => void;
}

export function useChatMessageActions({
  apiKey,
  session,
  setError,
  editingId,
  setEditingId,
  editDraft,
  setEditDraft,
  setCopiedId,
  setOpenReasoningKeys,
  executeTurn,
  onOpenChat,
}: UseChatMessageActionsArgs) {
  const {
    activeChat,
    setActiveChat,
    messages,
    setMessages,
    sending,
    swipingId,
    setLocalSending,
    nearBottomRef,
    refreshActiveMessages,
  } = session;

  const handleToggleReasoning = useCallback((key: string, open: boolean) => {
    setOpenReasoningKeys((prev) => {
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  function startEdit(messageId: string, content: string) {
    setEditingId(messageId);
    setEditDraft(content);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditDraft('');
  }

  /** Commits the inline editor.
   *
   *  - Save (resend = false): rewrite this row in place. Works for user and assistant messages;
   *    the server preserves the prior content as a variant, so nothing later is disturbed and
   *    nothing is re-sent.
   *  - Save & resend (user only): truncate from this message, then run a fresh streaming turn with
   *    the edited content appended. The original row is gone, so the user message appears once.
   */
  async function saveEdit(resend: boolean) {
    const messageId = editingId;
    const content = editDraft.trim();
    const target = messages.find((m) => m.messageId === messageId);
    if (
      !activeChat ||
      !messageId ||
      !content ||
      sending ||
      swipingId !== null ||
      !target ||
      (resend && target.role !== 'user')
    ) {
      return;
    }

    setError(null);
    setEditingId(null);
    setEditDraft('');

    if (!resend) {
      try {
        await editMessageContent(activeChat.chatId, messageId, content, apiKey);
        await refreshActiveMessages(activeChat.chatId);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'failed to save edit');
      }
      return;
    }

    setLocalSending(true);
    try {
      await truncateMessagesFrom(activeChat.chatId, messageId, apiKey);
      const idx = messages.findIndex((m) => m.messageId === messageId);
      const kept = idx === -1 ? messages : messages.slice(0, idx);
      const withEdit: DisplayMessage[] = [...kept, { role: 'user', content }];
      setMessages(withEdit);
      nearBottomRef.current = true;
      await executeTurn(activeChat, withEdit);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save edit');
    } finally {
      setLocalSending(false);
    }
  }

  /** Standalone delete — just that one message, no resend, everything else in the conversation
   *  (including anything after it) is left exactly as is. Stays immediate (no confirm), matching
   *  the existing action; the destructive conversation-wide variant is removeFrom below. */
  async function removeMessage(messageId: string) {
    if (!activeChat || sending || swipingId !== null) return;
    try {
      await deleteMessage(activeChat.chatId, messageId, apiKey);
      setMessages((prev) => prev.filter((m) => m.messageId !== messageId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete message');
    }
  }

  /** Delete from here — that message and everything chronologically after it, one destructive
   *  branch. Confirmed first because it can remove most of a conversation; the truncate route has
   *  no undo beyond the per-message variants it removes. */
  async function removeFrom(messageId: string) {
    if (!activeChat || sending || swipingId !== null) return;
    if (
      !(await confirmDialog({
        title: 'Delete this message and everything after it?',
        body: 'The deleted replies cannot be recovered.',
        danger: true,
      }))
    )
      return;
    try {
      await truncateMessagesFrom(activeChat.chatId, messageId, apiKey);
      await refreshActiveMessages(activeChat.chatId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete from here');
    }
  }

  /** Branches a new chat from this one at messageId (inclusive) and jumps straight to it —
   *  docs/chat-memory.md. Leaves the current chat completely untouched. */
  async function forkFrom(messageId: string) {
    if (!activeChat) return;
    try {
      const forked = await forkChat(activeChat.chatId, messageId, apiKey);
      onOpenChat?.(forked.chatId, forked.title);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to fork chat');
    }
  }

  /** Marks this chat done — the explicit signal (docs/principles.md §3) that triggers its
   *  end-of-chat long-term-memory extraction server-side. Once archived, a chat stops rolling
   *  into ongoing sync (chatMemorySync.ts), though it's still fully readable/searchable. */
  async function archiveCurrentChat() {
    if (!activeChat || activeChat.archivedAt) return;
    try {
      const archived = await archiveChat(activeChat.chatId, apiKey);
      setActiveChat(archived);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to archive chat');
    }
  }

  async function copyMessage(content: string, messageId?: string) {
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      showToast({
        tone: 'danger',
        message: 'Could not copy the message',
        detail: 'The browser blocked clipboard access.',
      });
      return;
    }
    if (messageId) {
      setCopiedId(messageId);
      window.setTimeout(() => setCopiedId((id) => (id === messageId ? null : id)), 1500);
    }
  }

  return {
    handleToggleReasoning,
    startEdit,
    cancelEdit,
    saveEdit,
    removeMessage,
    removeFrom,
    forkFrom,
    archiveCurrentChat,
    copyMessage,
  };
}
