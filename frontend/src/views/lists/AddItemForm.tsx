/**
 * @file frontend/src/views/lists/AddItemForm.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the sticky add-list/add-item form
 * @description
 * Draws the bottom sticky form: optionally the new-list fields, then the item name, and the
 * priority/due-date inputs the selected list chose to show. Every draft value and setter is a prop
 * held by ListsView, and submission goes straight to the owner's addItem handler — this component
 * neither calls the API nor remembers what was typed.
 *
 * @api-declaration
 * AddItemForm — props are the drafts, their setters, the item-input ref, the list flags, and addItem.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RefObject } from 'react';
import { Button, Input, Select, StickyForm } from '../../ui';
import { PRIORITIES } from '../listsFormat';
import AddListFields from './AddListFields';

interface AddItemFormProps {
  selectedListId: string | null;
  newListName: string;
  setNewListName: (name: string) => void;
  knownListNames: string[];
  itemInputRef: RefObject<HTMLInputElement | null>;
  newItemName: string;
  setNewItemName: (name: string) => void;
  showPriority: boolean;
  newItemPriority: string;
  setNewItemPriority: (priority: string) => void;
  showDueDates: boolean;
  newItemDueAt: string;
  setNewItemDueAt: (dueAt: string) => void;
  /** True while an add is in flight, so a second submit cannot write twice. */
  busy: boolean;
  addItem: () => void;
}

export default function AddItemForm({
  selectedListId,
  newListName,
  setNewListName,
  knownListNames,
  itemInputRef,
  newItemName,
  setNewItemName,
  showPriority,
  newItemPriority,
  setNewItemPriority,
  showDueDates,
  newItemDueAt,
  setNewItemDueAt,
  busy,
  addItem,
}: AddItemFormProps) {
  return (
    <StickyForm
      onSubmit={(e) => {
        e.preventDefault();
        addItem();
      }}
    >
      {!selectedListId && (
        <AddListFields
          newListName={newListName}
          setNewListName={setNewListName}
          knownListNames={knownListNames}
        />
      )}
      <Input
        ref={itemInputRef}
        value={newItemName}
        onChange={(e) => setNewItemName(e.target.value)}
        placeholder="Item name"
      />
      {showPriority && (
        <Select value={newItemPriority} onChange={(e) => setNewItemPriority(e.target.value)}>
          <option value="">Priority…</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      )}
      {showDueDates && <Input type="date" value={newItemDueAt} onChange={(e) => setNewItemDueAt(e.target.value)} />}
      <Button type="submit" variant="create" disabled={busy}>
        Add
      </Button>
    </StickyForm>
  );
}
