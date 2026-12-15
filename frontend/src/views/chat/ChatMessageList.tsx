/**
 * @file frontend/src/views/chat/ChatMessageList.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the chat history column (empty states, rows, live bubble)
 * @description
 * The `messages.map` and the optimistic assistant bubble moved verbatim out of ChatView, together
 * with the two empty states. All derivation — which row is the swipe target, which is the tail,
 * which actions are revealed — stays in the caller and arrives as props; every action is a
 * callback. This module owns no state and loads nothing.
 *
 * @api-declaration
 * ChatMessageList (default) — props mirror the inline values/handlers ChatView passed to
 *   ChatMessageRow, plus the history ref/scroll handler for its column.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { Dispatch, RefObject, SetStateAction } from 'react';
import ChatMessageRow from '../../components/chat/ChatMessageRow';
import { reasoningBlockKey } from '../../components/chat/ReasoningBlock';
import HomePanel from '../../components/HomePanel';
import type { DisplayMessage } from '../../components/chat/types';
import type { SummonableType } from '../../hooks/useTabs';
import type { PluginMenuItem } from '../../lib/viewRegistry';
import type { SwipeDirection } from '../../api/types';
import type { StreamingReply } from '../chatViewFormat';

interface ChatMessageListProps {
  messages: DisplayMessage[];
  chatId?: string;
  apiKey: string | null;
  onPickView?: (type: SummonableType) => void;
  /** Enabled add-ons that contribute a view, threaded to the landing deck. */
  plugins: readonly PluginMenuItem[];
  sending: boolean;
  streaming: StreamingReply | null;
  turnStatus: string | null;
  busy: boolean;
  editingId: string | null;
  editDraft: string;
  setEditDraft: (draft: string) => void;
  saveEdit: (resend: boolean) => Promise<void>;
  cancelEdit: () => void;
  startEdit: (messageId: string, content: string) => void;
  swipe: (messageId: string, direction: SwipeDirection) => Promise<void>;
  regenerate: (messageId: string) => void;
  copyMessage: (content: string, messageId?: string) => Promise<void>;
  forkFrom: (messageId: string) => Promise<void>;
  removeMessage: (messageId: string) => Promise<void>;
  removeFrom: (messageId: string) => Promise<void>;
  actionsVisibleId: string | null;
  setActionsVisibleId: Dispatch<SetStateAction<string | null>>;
  copiedId: string | null;
  openReasoningKeys: Set<string>;
  handleToggleReasoning: (key: string, open: boolean) => void;
  historyRef: RefObject<HTMLDivElement | null>;
  handleHistoryScroll: () => void;
}

export default function ChatMessageList({
  messages,
  chatId,
  apiKey,
  onPickView,
  plugins,
  sending,
  streaming,
  turnStatus,
  busy,
  editingId,
  editDraft,
  setEditDraft,
  saveEdit,
  cancelEdit,
  startEdit,
  swipe,
  regenerate,
  copyMessage,
  forkFrom,
  removeMessage,
  removeFrom,
  actionsVisibleId,
  setActionsVisibleId,
  copiedId,
  openReasoningKeys,
  handleToggleReasoning,
  historyRef,
  handleHistoryScroll,
}: ChatMessageListProps) {
  return (
    <div className="chat-history" ref={historyRef} onScroll={handleHistoryScroll}>
      {messages.length === 0 && chatId && <div className="empty-state">Ask Dibbler something.</div>}
      {messages.length === 0 && !chatId && (
        <div className="chat-empty-landing">
          <HomePanel
            apiKey={apiKey}
            plugins={plugins}
            onPick={(type) => {
              if (type !== 'chat') onPickView?.(type);
            }}
            compact
            hideChat
          />
        </div>
      )}
      {messages.map((m, i) => {
        const isLastAssistant = m.role === 'assistant' && !messages.slice(i + 1).some((x) => x.role === 'assistant');
        // The server's swipe/regeneration routes require the row to be the chat's actual tail,
        // not merely its last assistant reply: a trailing unanswered user row means no swipe.
        const canSwipe = i === messages.length - 1;
        const isLiveTarget =
          streaming !== null && m.messageId !== undefined && streaming.targetMessageId === m.messageId;
        const reasoningKey = reasoningBlockKey(m.messageId);
        return (
          <ChatMessageRow
            key={m.messageId ?? `pending-${i}`}
            message={m}
            apiKey={apiKey}
            isLastAssistant={isLastAssistant}
            canSwipe={canSwipe}
            busy={busy}
            live={
              isLiveTarget
                ? {
                    content: streaming.content,
                    reasoning: streaming.reasoning,
                    status: turnStatus,
                    ...(streaming.steps ? { steps: streaming.steps } : {}),
                  }
                : undefined
            }
            editing={editingId === m.messageId}
            editDraft={editDraft}
            onEditDraftChange={setEditDraft}
            onSaveEdit={(resend) => void saveEdit(resend)}
            onCancelEdit={cancelEdit}
            onStartEdit={() => {
              if (m.messageId) startEdit(m.messageId, m.content);
            }}
            onSwipe={(direction) => {
              if (m.messageId) void swipe(m.messageId, direction);
            }}
            onRegenerate={() => {
              if (m.messageId) regenerate(m.messageId);
            }}
            onCopy={(content) => void copyMessage(content, m.messageId)}
            onFork={() => {
              if (m.messageId) void forkFrom(m.messageId);
            }}
            onDelete={() => {
              if (m.messageId) void removeMessage(m.messageId);
            }}
            onTruncateFrom={() => {
              if (m.messageId) void removeFrom(m.messageId);
            }}
            actionsVisible={m.messageId !== undefined && actionsVisibleId === m.messageId}
            onToggleActions={() =>
              setActionsVisibleId((prev) => (m.messageId !== undefined && prev !== m.messageId ? m.messageId : null))
            }
            copied={m.messageId !== undefined && copiedId === m.messageId}
            reasoningOpen={openReasoningKeys.has(reasoningKey)}
            onToggleReasoning={(open) => handleToggleReasoning(reasoningKey, open)}
          />
        );
      })}
      {sending && streaming?.targetMessageId === undefined && (
        // A normal send's optimistic assistant bubble. A swipe/regeneration never lands here:
        // its live text is rendered by the target row above via the `live` prop.
        <ChatMessageRow
          message={{ role: 'assistant', content: '' }}
          apiKey={apiKey}
          isLastAssistant={false}
          canSwipe={false}
          busy
          live={{
            content: streaming?.content ?? '',
            reasoning: streaming?.reasoning ?? '',
            status: turnStatus,
            ...(streaming?.steps ? { steps: streaming.steps } : {}),
          }}
          editing={false}
          editDraft=""
          onEditDraftChange={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onStartEdit={() => {}}
          onSwipe={() => {}}
          onRegenerate={() => {}}
          onCopy={() => {}}
          onFork={() => {}}
          onDelete={() => {}}
          onTruncateFrom={() => {}}
          actionsVisible={false}
          onToggleActions={() => {}}
          copied={false}
          reasoningOpen={openReasoningKeys.has(reasoningBlockKey())}
          onToggleReasoning={(open) => handleToggleReasoning(reasoningBlockKey(), open)}
        />
      )}
    </div>
  );
}
