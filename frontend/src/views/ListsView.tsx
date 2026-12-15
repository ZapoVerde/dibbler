/**
 * @file frontend/src/views/ListsView.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — owns the loaded lists/items, filters, list settings, and form drafts
 * @description
 * The /lists route's stateful owner. It loads the selected list's items and every list's settings
 * through api/client, mutates them (add/complete/delete/update/settings/share refresh), and holds
 * the one copy of the filters (includeDone), the add/edit form drafts, and the sharing-modal
 * selection. The pure derivations live in listsFormat.ts and the render tree under lists/, so this
 * file is only state, effects, the calls that keep that state current, and the composition of
 * those children. It is a Stateful Owner rather than an IO Wrapper because the loaded items,
 * list settings, and drafts outlive any single request and are what the sidebar refreshes after.
 *
 * @api-declaration
 * ListsView — the /lists route; takes the API key, the sidebar's selected list, the viewer id, the
 * select/change callbacks that keep the sidebar's picker in step with a mutation here, and the
 * navigation offered by the calendar-add toast's action.
 * @contract
 *   assertions:
 *     purity:          impure (loads lists and items and mutates them through api/client)
 *     state_ownership: [loaded items, list settings, includeDone filter, loading/error, new-list/new-item drafts, add-in-flight flag, sharing selection, item input ref]
 *     external_io:     [api/client, toast store]
 */

import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '../api/client';
import type {
  AddListItemResult,
  CompleteListItemResult,
  CreateCalendarEventResult,
  DeleteListItemResult,
  ListItem,
  ListSummary,
  UpdateListItemResult,
  UpdateListSettingsResult,
} from '../api/types';
import ShareListModal from '../components/lists/ShareListModal';
import { EmptyState, Page, confirmDialog, showToast } from '../ui';
import { groupBySection } from './listsFormat';
import AddItemForm from './lists/AddItemForm';
import ListItemSection from './lists/ListItemSection';
import ListToolbar from './lists/ListToolbar';
import './ListsView.css';

interface ListsViewProps {
  apiKey: string | null;
  /** Which list to show — picked in the sidebar's ListsBrowser. Null = nothing picked yet. */
  selectedListId: string | null;
  /** /v1/whoami's user id, used only to decide whether attribution is news to this viewer. */
  currentUserId: string | null;
  /** Focuses a list by id — called after adding an item, so a brand-new list is shown immediately. */
  onSelectList: (listId: string) => void;
  /** Tells the sidebar to re-fetch its list picker after a mutation might have added one. */
  onChanged: () => void;
  /** Navigation offered by the calendar-add toast's action. */
  onOpenCalendar?: () => void;
}

export default function ListsView({ apiKey, selectedListId, currentUserId, onSelectList, onChanged, onOpenCalendar }: ListsViewProps) {
  const [items, setItems] = useState<ListItem[]>([]);
  const [listSettings, setListSettings] = useState<ListSummary[]>([]);
  const [includeDone, setIncludeDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newListName, setNewListName] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemPriority, setNewItemPriority] = useState('');
  const [newItemDueAt, setNewItemDueAt] = useState('');
  const [sharingList, setSharingList] = useState<ListSummary | null>(null);
  const [addingItem, setAddingItem] = useState(false);
  const itemInputRef = useRef<HTMLInputElement>(null);

  async function reload(listIdOverride?: string | null) {
    const listId = listIdOverride === undefined ? selectedListId : listIdOverride;
    setLoading(true);
    setError(null);
    try {
      const [itemsResult, listsResult] = await Promise.all([
        listId
          ? callTool<ListItem[]>('get_list_items', { list_id: listId, include_done: includeDone }, apiKey)
          : Promise.resolve([] as ListItem[]),
        callTool<ListSummary[]>('get_lists', {}, apiKey),
      ]);
      setItems(itemsResult);
      setListSettings(listsResult);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load lists');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeDone, selectedListId]);

  const selectedList = selectedListId
    ? listSettings.find((l) => l.listId === selectedListId)
    : undefined;
  const isOwner = selectedList?.isOwner ?? false;
  const isShared = (selectedList?.sharedWith.length ?? 0) > 0;
  // Off by default (db/migrations/0041_list_display_flags.sql): a list this view hasn't seen a
  // get_lists row for yet behaves the same as one explicitly toggled off.
  const showPriority = selectedList?.showPriority ?? false;
  const showDueDates = selectedList?.showDueDates ?? false;

  async function updateListSettings(patch: { show_priority?: boolean; show_due_dates?: boolean }) {
    if (!selectedListId) return;
    try {
      await callTool<UpdateListSettingsResult>('update_list_settings', { list_id: selectedListId, ...patch }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update list settings');
    }
  }

  async function addItem() {
    if (addingItem) return;
    if (!newItemName.trim()) return;
    if (!selectedListId && !newListName.trim()) return;
    setAddingItem(true);
    try {
      const result = await callTool<AddListItemResult>(
        'add_list_item',
        {
          ...(selectedListId ? { list_id: selectedListId } : { list_name: newListName.trim() }),
          item_name: newItemName.trim(),
          ...(newItemPriority ? { priority: newItemPriority } : {}),
          ...(newItemDueAt ? { due_at: newItemDueAt } : {}),
        },
        apiKey,
      );
      setNewItemName('');
      setNewListName('');
      setNewItemPriority('');
      setNewItemDueAt('');
      onSelectList(result.listId);
      onChanged();
      await reload(result.listId);
      itemInputRef.current?.focus();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add item');
    } finally {
      setAddingItem(false);
    }
  }

  async function updateItem(item: ListItem, patch: { priority?: string; due_at?: string }) {
    try {
      await callTool<UpdateListItemResult>('update_list_item', { item_id: item.itemId, ...patch }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update item');
    }
  }

  // Promotes the due date to a real calendar event, linked back to this item (defaults to
  // visibility='private' via create_calendar_event's own linked-event default — see
  // db/migrations/0025_calendar_links_visibility.sql). One-directional: this item's dueAt stays
  // the source of truth and is never kept in sync with the event created here afterward.
  // create_calendar_event is idempotent for a linked create (createCalendarEventTool.ts) — a
  // second click reuses the existing event (created: false) rather than duplicating it.
  async function addToCalendar(item: ListItem) {
    if (!item.dueAt) return;
    try {
      const result = await callTool<CreateCalendarEventResult>(
        'create_calendar_event',
        { title: item.itemName, start_time: item.dueAt, end_time: item.dueAt, linked_list_item_id: item.itemId },
        apiKey,
      );
      showToast({
        tone: result.created ? 'success' : 'info',
        message: result.created ? 'Added to calendar' : 'Already on the calendar',
        detail: result.created ? item.itemName : 'Nothing was duplicated.',
        action:
          result.created && onOpenCalendar
            ? { label: 'Open calendar', onClick: onOpenCalendar }
            : undefined,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add to calendar');
    }
  }

  async function removeItem(item: ListItem) {
    if (!(await confirmDialog({ title: `Delete “${item.itemName}”?`, body: 'This item is removed from the list permanently.', danger: true }))) return;
    try {
      await callTool<DeleteListItemResult>('delete_list_item', { item_id: item.itemId }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete item');
    }
  }

  async function completeItem(item: ListItem) {
    try {
      await callTool<CompleteListItemResult>('complete_list_item', { item_id: item.itemId }, apiKey);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to complete item');
    }
  }

  const knownListNames = listSettings.map((l) => l.name);
  const bySection = groupBySection(items);

  return (
    <Page>
      {error && <div className="error-banner">{error}</div>}

      <ListToolbar
        includeDone={includeDone}
        setIncludeDone={setIncludeDone}
        selectedListId={selectedListId}
        isOwner={isOwner}
        showPriority={showPriority}
        showDueDates={showDueDates}
        updateListSettings={updateListSettings}
      />

      {loading && items.length === 0 && <EmptyState>Loading…</EmptyState>}
      {!loading && !selectedListId && (
        <EmptyState>Pick a list from the sidebar, or add an item below to start one.</EmptyState>
      )}
      {!loading && selectedListId && items.length === 0 && (
        <EmptyState>Nothing in "{selectedList?.name ?? 'this list'}" yet.</EmptyState>
      )}

      {selectedListId && (
        <ListItemSection
          selectedList={selectedList}
          isOwner={isOwner}
          isShared={isShared}
          bySection={bySection}
          showPriority={showPriority}
          showDueDates={showDueDates}
          currentUserId={currentUserId}
          setSharingList={setSharingList}
          completeItem={completeItem}
          removeItem={removeItem}
          updateItem={updateItem}
          addToCalendar={addToCalendar}
        />
      )}

      <AddItemForm
        selectedListId={selectedListId}
        newListName={newListName}
        setNewListName={setNewListName}
        knownListNames={knownListNames}
        itemInputRef={itemInputRef}
        newItemName={newItemName}
        setNewItemName={setNewItemName}
        showPriority={showPriority}
        newItemPriority={newItemPriority}
        setNewItemPriority={setNewItemPriority}
        showDueDates={showDueDates}
        newItemDueAt={newItemDueAt}
        setNewItemDueAt={setNewItemDueAt}
        busy={addingItem}
        addItem={addItem}
      />

      {sharingList && (
        <ShareListModal
          apiKey={apiKey}
          list={sharingList}
          onClose={() => setSharingList(null)}
          onSaved={() => {
            onChanged();
            void reload();
          }}
        />
      )}
    </Page>
  );
}
