/**
 * @file frontend/src/components/sidebar/ListsBrowser.tsx
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — the Lists tab's sidebar picker
 * @description
 * Reads `get_lists` rather than deriving names from item rows, so an empty list is visible and a
 * list is selected by id. That matters once per-member sharing exists: two visible lists can share
 * a name ("Errands" yours, "Errands" shared by another member), and a name-keyed picker would
 * silently merge them. Rows for a list you do not own show the owner's name and hide the delete
 * control, matching the server's owner-only rule.
 *
 * Deleting is a real tool, and the confirm dialog stays here rather than in the view because the
 * rail is where the action lives.
 *
 * @api-declaration
 * ListsBrowser — props: apiKey, selectedListId, onSelect(listId), onDeselect, refreshKey
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO through the tools it calls)
 *     state_ownership: [the fetched list summaries]
 *     external_io:     [the Dibbler HTTP tool surface]
 */
import { useEffect, useState } from 'react';
import { ApiError, callTool } from '../../api/client';
import type { DeleteListResult, ListSummary } from '../../api/types';
import { confirmDialog } from '../../ui';

interface ListsBrowserProps {
  apiKey: string | null;
  selectedListId: string | null;
  onSelect: (listId: string) => void;
  onDeselect: () => void;
  /** Bumped by ListsView after a mutation that might add a new list. */
  refreshKey: number;
}

export default function ListsBrowser({ apiKey, selectedListId, onSelect, onDeselect, refreshKey }: ListsBrowserProps) {
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    try {
      setLists(await callTool<ListSummary[]>('get_lists', {}, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load lists');
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, refreshKey]);

  async function removeList(list: ListSummary) {
    const ok = await confirmDialog({
      title: `Delete the list “${list.name}”?`,
      body: 'Everything on it is deleted too. This cannot be undone.',
      danger: true,
    });
    if (!ok) return;
    setError(null);
    try {
      await callTool<DeleteListResult>('delete_list', { list_id: list.listId }, apiKey);
      if (list.listId === selectedListId) onDeselect();
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete list');
    }
  }

  return (
    <div className="sidebar-browser">
      {error && <div className="error-banner">{error}</div>}
      <div className="sidebar-list">
        {lists.map((list) => (
          <div
            key={list.listId}
            className={`sidebar-row${list.listId === selectedListId ? ' active' : ''}`}
            onClick={() => onSelect(list.listId)}
          >
            <span className="sidebar-row-title">{list.name}</span>
            {!list.isOwner && <span className="sidebar-row-meta">Shared by {list.ownerName}</span>}
            {list.isOwner && (
              <button
                className="sidebar-row-delete"
                title="Delete list"
                onClick={(e) => {
                  e.stopPropagation();
                  removeList(list);
                }}
              >
                &times;
              </button>
            )}
          </div>
        ))}
        {lists.length === 0 && <div className="empty-state small">No lists yet — add an item to create one.</div>}
      </div>
    </div>
  );
}
