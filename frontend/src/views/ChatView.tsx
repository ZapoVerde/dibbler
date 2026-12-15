/**
 * @file frontend/src/views/ChatView.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — one chat tab: its composer flag, catalogs and per-message UI
 * @description
 * The chat tab's composition point after the split. The conversation, streaming turn, durable
 * binding and status poll live in useChatSession; send/stop in useChatTurn; swipe in useChatSwipe;
 * message mutations in useChatMessageActions; staging in useChatAttachments; settings in
 * ChatSettings. What remains here is the state that belongs to the mounted view rather than to any
 * one region — whether the composer has text, the error banner, the settings rail's collapse, the
 * folder/tool catalogs, and the per-message edit/copy/reveal flags the chat-switch effect resets.
 * Its default export and props are unchanged for App.tsx.
 *
 * @api-declaration
 * ChatView (default) — props unchanged: apiKey, chatId, onChatCreated, onTitleChange, onOpenChat,
 *   sidebarCollapsed, onToggleSidebar, tabId, onPickView.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state; reads folder/tool catalogs on mount)
 *     state_ownership: [composerHasText, error, settingsCollapsed, allTools, folders,
 *                       mobileShowCanvas, editingId, editDraft, copiedId, actionsVisibleId,
 *                       openReasoningKeys]
 *     external_io:     [GET /v1/folders, GET /v1/tools, tab-work registry]
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { listFolders, listTools } from '../api/client';
import type { Folder, ToolCatalogEntry } from '../api/types';
import type { ChatComposerHandle } from '../components/chat/ChatComposer';
import StagingBar from '../components/attachments/StagingBar';
import ImageStagingBar from '../components/attachments/ImageStagingBar';
import type { SummonableType } from '../hooks/useTabs';
import { useTabWork } from '../hooks/useTabWork';
import { useChatAttachments } from './chat/useChatAttachments';
import { useChatBackdrop } from '../hooks/useChatBackdrop';
import { useChatTheme } from '../hooks/useChatTheme';
import { useChatSession } from './chat/useChatSession';
import { useChatTurn } from './chat/useChatTurn';
import { useChatSwipe } from './chat/useChatSwipe';
import { useChatMessageActions } from './chat/useChatMessageActions';
import { useChatMessageUi } from './chat/useChatMessageUi';
import ChatHeader from './chat/ChatHeader';
import ChatNotices from './chat/ChatNotices';
import ChatMessageList from './chat/ChatMessageList';
import ChatBackdrop from './chat/ChatBackdrop';
import type { PluginMenuItem } from '../lib/viewRegistry';
import ChatComposerBar from './chat/ChatComposerBar';
import ChatSidePanes from './chat/ChatSidePanes';
import './ChatView.css';

interface ChatViewProps {
  apiKey: string | null;
  /** undefined = a fresh, not-yet-created chat (today's "New chat" state). Once set by a parent
   *  tab (either up front, from History, or via onChatCreated below), it never changes again for
   *  the lifetime of this component — tabs are single-purpose and never swap which chat they show. */
  chatId?: string;
  /** Fires the moment a fresh chat gets a real id — the lazy createChat() on first send. Lets the
   *  owning tab learn the id (and initial title) so it can persist/label itself. */
  onChatCreated?: (chatId: string, title: string) => void;
  /** Fires whenever this chat's title changes (e.g. the server's first-message auto-title) so the
   *  owning tab's label stays in sync. */
  onTitleChange?: (title: string) => void;
  /** Focuses (or opens) a chat tab by id — used by the "Fork from here" action to jump straight
   *  to the new branch once it's created (useTabs.ts's openChat). */
  onOpenChat?: (chatId: string, title?: string) => void;
  /** Chat's second title bar doubles as the shared one (see App.tsx): it hosts the left rail's
   *  mobile toggle rather than stacking a separate ViewTitleBar above it. */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** The owning tab, so an unsent draft is registered with the tab strip's close guard. */
  tabId?: string;
  /** Opens a specialist view from the landing deck's launcher — the same summon the blank tab and
   *  the app menu use, so an empty chat is a real home rather than a dead end. */
  onPickView?: (type: SummonableType) => void;
  /** Enabled add-ons that contribute a view, so the empty-chat landing offers the same destinations
   *  as the app menu rather than only the platform half. */
  plugins: readonly PluginMenuItem[];
}

export default function ChatView({
  apiKey,
  chatId,
  onChatCreated,
  onTitleChange,
  onOpenChat,
  sidebarCollapsed,
  onToggleSidebar,
  tabId,
  onPickView,
  plugins,
}: ChatViewProps) {
  // The composer owns its draft locally (ChatComposer); these two are all ChatView needs from it.
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const [composerHasText, setComposerHasText] = useState(false);
  // Stable so ChatComposer's isEmpty effect fires only when the boolean actually changes, not on
  // every ChatView render (each keystroke is local to the composer by design).
  const handleComposerEmptyChange = useCallback((isEmpty: boolean) => setComposerHasText(!isEmpty), []);
  const [error, setError] = useState<string | null>(null);

  // Staged file/image attachments for this tab; never persisted by that hook.
  const {
    stagedFiles,
    setStagedFiles,
    stagedImages,
    setStagedImages,
    attaching,
    fileInputRef,
    attachFiles,
    removeStagedFile,
    removeStagedImage,
  } = useChatAttachments({ apiKey, setError });

  // Settings rail state — collapsed by default, but (unlike the old gear-icon toggle) available
  // even before a chat exists, so a system prompt/model/tools can be set up before the first
  // message. pendingSettings holds a save made before activeChat exists; send() applies it right
  // after the lazy createChat() so the very first message already sees it.
  const [settingsCollapsed, setSettingsCollapsed] = useState(true);
  const [allTools, setAllTools] = useState<ToolCatalogEntry[]>([]);
  // Mobile-only: chat and Canvas are full flex-1 panes side by side (ChatView.css), which is fine
  // on desktop but leaves neither one readable on a phone-width screen. Below the breakpoint, only
  // one of the two is shown at a time — this tracks which. Irrelevant on desktop, where both
  // panes are always visible and this toggle is hidden.
  const [mobileShowCanvas, setMobileShowCanvas] = useState(false);

  // Per-message edit/copy/reveal state lives in its own owner so the chat-switch effect and the
  // message actions share the setters without either importing the other.
  const {
    editingId,
    setEditingId,
    editDraft,
    setEditDraft,
    copiedId,
    setCopiedId,
    actionsVisibleId,
    setActionsVisibleId,
    openReasoningKeys,
    setOpenReasoningKeys,
  } = useChatMessageUi();

  // A chat tab's unsaved work is whatever the user has typed or attached but not sent. Registering
  // it makes the tab strip's close guard real for the one view where losing a draft is most likely
  // (the close button sits directly above the composer). An in-flight turn is deliberately not
  // counted as unsaved: durable turns are server-owned and survive a reload.
  useTabWork(tabId, composerHasText || stagedFiles.length > 0 || stagedImages.length > 0, false);
  // Read-only here — just for the settings pane's folder-assignment dropdown. Creating/deleting
  // folders is the sidebar's ChatBrowser's job now.
  const [folders, setFolders] = useState<Folder[]>([]);

  useEffect(() => {
    listFolders(apiKey).then(setFolders).catch(() => {});
    listTools(apiKey).then(setAllTools).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const session = useChatSession({
    apiKey,
    chatId,
    onChatCreated,
    onTitleChange,
    setError,
    setSettingsCollapsed,
    setMobileShowCanvas,
    setEditingId,
    setActionsVisibleId,
  });

  // A view preference, not chat data: per chat, in this browser (theme/backdrops.ts).
  const { backdropId, setBackdropId } = useChatBackdrop(session.activeChat?.chatId);
  // The server-side living theme for this chat; polls only while it is enabled.
  const chatTheme = useChatTheme(session.activeChat?.chatId, apiKey, session.messages.length);

  const turn = useChatTurn({
    apiKey,
    session,
    setError,
    composerRef,
    setComposerHasText,
    stagedFiles,
    setStagedFiles,
    stagedImages,
    setStagedImages,
  });

  const swipeApi = useChatSwipe({ apiKey, session, setError });

  const actions = useChatMessageActions({
    apiKey,
    session,
    setError,
    editingId,
    setEditingId,
    editDraft,
    setEditDraft,
    setCopiedId,
    setOpenReasoningKeys,
    executeTurn: turn.executeTurn,
    onOpenChat,
  });

  // Resend is offered exactly when the last thing in the transcript is an unanswered user message
  // (a Stop or failure left it that way) and the composer/staging are empty, so the button can
  // not be confused with sending something new.
  const { messages, sending, swipingId } = session;
  const lastMessage = messages[messages.length - 1];
  // Everything that mutates or starts a turn is disabled while either a normal send or a
  // swipe/regeneration owns the conversation's tail.
  const busy = sending || swipingId !== null;
  const canResend =
    !busy &&
    lastMessage?.role === 'user' &&
    !composerHasText &&
    stagedFiles.length === 0 &&
    stagedImages.length === 0;

  const activeChat = session.activeChat;

  return (
    <div className={`chat-view${mobileShowCanvas ? ' mobile-canvas' : ''}`}>
      <div className="chat-main">
        <ChatBackdrop
          id={backdropId}
          imageUrl={chatTheme.state?.enabled ? chatTheme.imageUrl : null}
        />
        <ChatNotices
          error={error}
          downloadNotice={session.downloadNotice}
          setDownloadNotice={session.setDownloadNotice}
        />

        <ChatHeader
          activeChat={activeChat}
          sidebarCollapsed={sidebarCollapsed}
          settingsCollapsed={settingsCollapsed}
          mobileShowCanvas={mobileShowCanvas}
          onToggleSidebar={onToggleSidebar}
          setMobileShowCanvas={setMobileShowCanvas}
          setSettingsCollapsed={setSettingsCollapsed}
          archiveCurrentChat={actions.archiveCurrentChat}
        />

        <ChatMessageList
          messages={messages}
          chatId={chatId}
          apiKey={apiKey}
          onPickView={onPickView}
          plugins={plugins}
          sending={sending}
          streaming={session.streaming}
          turnStatus={session.turnStatus}
          busy={busy}
          editingId={editingId}
          editDraft={editDraft}
          setEditDraft={setEditDraft}
          saveEdit={actions.saveEdit}
          cancelEdit={actions.cancelEdit}
          startEdit={actions.startEdit}
          swipe={swipeApi.swipe}
          regenerate={swipeApi.regenerate}
          copyMessage={actions.copyMessage}
          forkFrom={actions.forkFrom}
          removeMessage={actions.removeMessage}
          removeFrom={actions.removeFrom}
          actionsVisibleId={actionsVisibleId}
          setActionsVisibleId={setActionsVisibleId}
          copiedId={copiedId}
          openReasoningKeys={openReasoningKeys}
          handleToggleReasoning={actions.handleToggleReasoning}
          historyRef={session.historyRef}
          handleHistoryScroll={session.handleHistoryScroll}
        />

        <StagingBar attachments={stagedFiles} apiKey={apiKey} onRemove={removeStagedFile} />
        <ImageStagingBar images={stagedImages} onRemove={removeStagedImage} />

        <ChatComposerBar
          fileInputRef={fileInputRef}
          attaching={attaching}
          attachFiles={attachFiles}
          composerRef={composerRef}
          send={turn.send}
          handleComposerEmptyChange={handleComposerEmptyChange}
          stopping={session.stopping}
          busy={busy}
          canResend={canResend}
          resendLastTurn={turn.resendLastTurn}
          stopTurn={turn.stopTurn}
          composerHasText={composerHasText}
          stagedFiles={stagedFiles}
          stagedImages={stagedImages}
        />
      </div>

      <ChatSidePanes
        apiKey={apiKey}
        tabId={tabId}
        activeChat={activeChat}
        messages={messages}
        folders={folders}
        allTools={allTools}
        saveSettings={turn.saveSettings}
        backdropId={backdropId}
        onBackdropChange={setBackdropId}
        theme={chatTheme.state}
        onLivingChange={chatTheme.setEnabled}
        closeCanvas={session.closeCanvas}
        settingsCollapsed={settingsCollapsed}
        setSettingsCollapsed={setSettingsCollapsed}
      />
    </div>
  );
}
