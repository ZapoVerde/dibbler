/**
 * @file frontend/src/views/chat/ChatSidePanes.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — the canvas pane and the settings rail beside chat
 * @description
 * ChatView's two secondary panes moved verbatim, in their original DOM order: the Canvas panel
 * shown when the chat has a canvas note, and the collapsible settings rail that hosts ChatSettings.
 * Every visibility flag, selection and callback arrives as a prop; this module owns nothing and
 * performs no calls.
 *
 * @api-declaration
 * ChatSidePanes (default) — props: apiKey, tabId, activeChat, messages, folders, allTools, saveSettings,
 *   backdropId, onBackdropChange, theme, onLivingChange, closeCanvas, settingsCollapsed,
 *   setSettingsCollapsed.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import CanvasPanel from '../../components/canvas/CanvasPanel';
import { Button, Icon } from '../../ui';
import type { ChatParams, ChatSessionRow, ChatThemeState, Folder, ToolCatalogEntry } from '../../api/types';
import type { DisplayMessage } from '../../components/chat/types';
import type { ChatBackdropId } from '../../theme/backdrops';
import ChatSettings from './ChatSettings';

interface ChatSidePanesProps {
  apiKey: string | null;
  /** The owning chat tab, so the Canvas note editor registers its draft there. */
  tabId?: string;
  activeChat: ChatSessionRow | null;
  messages: DisplayMessage[];
  folders: Folder[];
  allTools: ToolCatalogEntry[];
  saveSettings: (patch: {
    params?: ChatParams;
    tool_names?: string[] | null;
    prompt_stack_id?: string | null;
    folder_id?: string | null;
    title?: string;
  }) => Promise<void>;
  /** The current chat's backdrop id, owned by ChatView's useChatBackdrop. */
  backdropId: ChatBackdropId | null;
  onBackdropChange: (id: ChatBackdropId | null) => void;
  /** The living theme state and its toggle, owned by ChatView's useChatTheme. */
  theme: ChatThemeState | null;
  onLivingChange: (enabled: boolean) => void;
  closeCanvas: () => void;
  settingsCollapsed: boolean;
  setSettingsCollapsed: (update: (value: boolean) => boolean) => void;
}

export default function ChatSidePanes({
  apiKey,
  tabId,
  activeChat,
  messages,
  folders,
  allTools,
  saveSettings,
  backdropId,
  onBackdropChange,
  theme,
  onLivingChange,
  closeCanvas,
  settingsCollapsed,
  setSettingsCollapsed,
}: ChatSidePanesProps) {
  return (
    <>
      {activeChat?.canvasNoteId && (
        <CanvasPanel
          apiKey={apiKey}
          tabId={tabId}
          noteId={activeChat.canvasNoteId}
          refreshToken={messages.length}
          onClose={closeCanvas}
        />
      )}

      <div className={`chat-settings-rail${settingsCollapsed ? ' collapsed' : ''}`}>
        <div className="chat-settings-rail-header">
          <Button
            variant="icon"
            className="chat-settings-toggle"
            title={settingsCollapsed ? 'Show chat settings' : 'Hide chat settings'}
            aria-label={settingsCollapsed ? 'Show chat settings' : 'Hide chat settings'}
            onClick={() => setSettingsCollapsed((c) => !c)}
          >
            <Icon name={settingsCollapsed ? 'chevronLeft' : 'chevronRight'} size={0.95} />
          </Button>
        </div>
        {!settingsCollapsed && (
          <div className="chat-settings-rail-content">
            <ChatSettings
              key={activeChat?.chatId ?? 'new-chat'}
              apiKey={apiKey}
              session={activeChat}
              folders={folders}
              allTools={allTools}
              backdropId={backdropId}
              onBackdropChange={onBackdropChange}
              theme={theme}
              onLivingChange={onLivingChange}
              onSave={saveSettings}
            />
          </div>
        )}
      </div>
    </>
  );
}
