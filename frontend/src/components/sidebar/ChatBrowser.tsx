/**
 * @file frontend/src/components/sidebar/ChatBrowser.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the sidebar's chat list, folders, search text and load error
 * @description
 * The sidebar's chat browser: folders and past chat sessions, with a debounced search, create/delete
 * for folders and delete for chats. Clicking a chat hands its id and title to onOpenChat (wired to
 * useTabs.openChat), which opens or focuses a tab. This module does not open tabs, render chat
 * content, or move chats between folders; it lists and deletes only.
 *
 * Search is debounced by 300ms through a timer held in a ref, so typing issues one listChats call
 * rather than one per keystroke. Folder grouping is derived on every render: chats are keyed by
 * folderId and the null bucket (ungrouped chats) is rendered after all folders. Deleting a folder
 * keeps its chats — the backend drops them to the null bucket rather than deleting them. On a failed
 * load the error banner is set but the previously loaded lists are left in place.
 *
 * @api-declaration
 * default export ChatBrowser({ apiKey, onOpenChat }) — lists folders/chats, debounces search, and confirms destructive deletes
 *
 * @contract
 *   assertions:
 *     purity:          impure (holds React state and calls the /v1 API)
 *     state_ownership: [chat list, folder list, search text, load/delete error]
 *     external_io:     [/v1/chats, /v1/folders]
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, createFolder, deleteChat, deleteFolder, listChats, listFolders } from '../../api/client';
import type { ChatSummary, Folder } from '../../api/types';
import { Button, confirmDialog, promptDialog } from '../../ui';

interface ChatBrowserProps {
  apiKey: string | null;
  /** Opens (or focuses, if already open in another tab) a chat — wired to useTabs' openChat. */
  onOpenChat: (chatId: string, title?: string) => void;
}

// The sidebar's chat browser: folders + past chat sessions, click to open/focus a chat tab.
export default function ChatBrowser({ apiKey, onOpenChat }: ChatBrowserProps) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const searchTimer = useRef<number | null>(null);

  async function refresh(searchText?: string) {
    try {
      const [chatList, folderList] = await Promise.all([
        listChats(apiKey, searchText || undefined),
        listFolders(apiKey),
      ]);
      setChats(chatList);
      setFolders(folderList);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load chats');
    }
  }

  useEffect(() => {
    refresh();
    return () => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onSearchChange(text: string) {
    setSearch(text);
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => refresh(text), 300);
  }

  async function removeChat(chatId: string, title: string) {
    const ok = await confirmDialog({
      title: `Delete “${title}”?`,
      body: 'The conversation and its messages are removed.',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteChat(chatId, apiKey);
      await refresh(search);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete chat');
    }
  }

  async function addFolder() {
    const name = await promptDialog({ title: 'New folder', label: 'Folder name' });
    if (!name) return;
    try {
      await createFolder(name, apiKey);
      await refresh(search);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to create folder');
    }
  }

  async function removeFolder(folderId: string, name: string) {
    const ok = await confirmDialog({
      title: `Delete the folder “${name}”?`,
      body: 'The chats inside it are kept, but lose their folder.',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteFolder(folderId, apiKey);
      await refresh(search);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete folder');
    }
  }

  const chatsByFolder = new Map<string | null, ChatSummary[]>();
  for (const chat of chats) {
    const key = chat.folderId;
    if (!chatsByFolder.has(key)) chatsByFolder.set(key, []);
    chatsByFolder.get(key)!.push(chat);
  }

  function renderChatRow(chat: ChatSummary) {
    return (
      <div key={chat.chatId} className="sidebar-row" onClick={() => onOpenChat(chat.chatId, chat.title)}>
        <span className="sidebar-row-title">{chat.title}</span>
        <button
          className="sidebar-row-delete"
          title="Delete chat"
          onClick={(e) => {
            e.stopPropagation();
            removeChat(chat.chatId, chat.title);
          }}
        >
          &times;
        </button>
      </div>
    );
  }

  return (
    <div className="sidebar-browser">
      {error && <div className="error-banner">{error}</div>}
      <div className="sidebar-actions">
        <input
          className="sidebar-search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search chats…"
        />
        <Button variant="outline-create" size="sm" title="New folder" onClick={addFolder}>
          + Folder
        </Button>
      </div>
      <div className="sidebar-list">
        {folders.map((folder) => (
          <div key={folder.folderId} className="sidebar-group">
            <div className="sidebar-group-name">
              <span>{folder.name}</span>
              <button
                className="sidebar-row-delete"
                title="Delete folder (chats are kept)"
                onClick={() => removeFolder(folder.folderId, folder.name)}
              >
                &times;
              </button>
            </div>
            {(chatsByFolder.get(folder.folderId) ?? []).map(renderChatRow)}
          </div>
        ))}
        {(chatsByFolder.get(null) ?? []).map(renderChatRow)}
        {chats.length === 0 && <div className="empty-state small">No chats yet.</div>}
      </div>
    </div>
  );
}
