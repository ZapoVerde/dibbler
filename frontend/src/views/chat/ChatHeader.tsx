/**
 * @file frontend/src/views/chat/ChatHeader.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the chat view's title/action bar
 * @description
 * The header's JSX moved verbatim out of ChatView: the mobile sidebar summon, the title, the
 * archive affordance and the mobile canvas/settings toggles. Every action arrives as a callback
 * and every conditional as a prop, so this module owns no state and knows nothing about chats
 * beyond the session fields it draws.
 *
 * @api-declaration
 * ChatHeader (default) — props: activeChat, sidebarCollapsed, settingsCollapsed, mobileShowCanvas,
 *   onToggleSidebar, setMobileShowCanvas, setSettingsCollapsed, archiveCurrentChat.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { Button, Icon } from '../../ui';
import type { ChatSessionRow } from '../../api/types';

interface ChatHeaderProps {
  activeChat: ChatSessionRow | null;
  sidebarCollapsed: boolean;
  settingsCollapsed: boolean;
  mobileShowCanvas: boolean;
  onToggleSidebar: () => void;
  setMobileShowCanvas: (update: (value: boolean) => boolean) => void;
  setSettingsCollapsed: (update: (value: boolean) => boolean) => void;
  archiveCurrentChat: () => void;
}

export default function ChatHeader({
  activeChat,
  sidebarCollapsed,
  settingsCollapsed,
  mobileShowCanvas,
  onToggleSidebar,
  setMobileShowCanvas,
  setSettingsCollapsed,
  archiveCurrentChat,
}: ChatHeaderProps) {
  return (
    <div className="chat-header">
      <Button
        variant="icon"
        className="sidebar-summon mobile-only"
        title={sidebarCollapsed ? 'Open menu' : 'Close menu'}
        onClick={onToggleSidebar}
      >
        <Icon name={sidebarCollapsed ? 'menu' : 'chevronLeft'} size={1} />
      </Button>
      <span className="chat-title">{activeChat?.title ?? 'New chat'}</span>
      {activeChat && !activeChat.archivedAt && (
        <button type="button" className="chat-archive-button" title="Mark this chat done — extracts anything worth remembering long-term" onClick={archiveCurrentChat}>
          Archive
        </button>
      )}
      {activeChat?.archivedAt && <span className="chat-archived-badge" title={activeChat.archivedAt}>Archived</span>}
      {activeChat?.canvasNoteId && (
        <button
          type="button"
          className="chat-canvas-switch mobile-only"
          onClick={() => setMobileShowCanvas((v) => !v)}
        >
          {mobileShowCanvas ? '💬 Chat' : '📄 Canvas'}
        </button>
      )}
      <Button
        variant="icon"
        type="button"
        className="chat-settings-summon mobile-only"
        title={settingsCollapsed ? 'Show chat settings' : 'Hide chat settings'}
        aria-label={settingsCollapsed ? 'Show chat settings' : 'Hide chat settings'}
        onClick={() => setSettingsCollapsed((c) => !c)}
      >
        <Icon name="gear" size={1} />
      </Button>
    </div>
  );
}
