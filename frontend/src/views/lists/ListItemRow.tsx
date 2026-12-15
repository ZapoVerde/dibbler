/**
 * @file frontend/src/views/lists/ListItemRow.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — one row of a list, with its inline item controls
 * @description
 * Draws a single item: its completion checkbox, priority and due-date badges, delete button,
 * attribution line, and — when the list shows them — the priority select, due-date input, and
 * add-to-calendar button. It derives only what it draws (overdue, attribution, canDelete) from
 * its props and calls the owner's handlers; it fetches and stores nothing. The row's JSX is the
 * view's original list-item JSX moved here unchanged.
 *
 * @api-declaration
 * ListItemRow — props are the item, the viewer/list flags, and the callbacks the owner uses to
 * complete, delete, update, or calendar an item.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ListItem } from '../../api/types';
import { Badge } from '../../ui';
import { PRIORITIES, attributionFor, toDateInputValue } from '../listsFormat';

interface ListItemRowProps {
  item: ListItem;
  isShared: boolean;
  currentUserId: string | null;
  isOwner: boolean;
  showPriority: boolean;
  showDueDates: boolean;
  completeItem: (item: ListItem) => void;
  removeItem: (item: ListItem) => void;
  updateItem: (item: ListItem, patch: { priority?: string; due_at?: string }) => void;
  addToCalendar: (item: ListItem) => void;
}

export default function ListItemRow({
  item,
  isShared,
  currentUserId,
  isOwner,
  showPriority,
  showDueDates,
  completeItem,
  removeItem,
  updateItem,
  addToCalendar,
}: ListItemRowProps) {
  const overdue = item.status === 'pending' && !!item.dueAt && item.dueAt < new Date().toISOString();
  const attribution = isShared ? attributionFor(item, currentUserId) : '';
  const canDelete = isOwner || item.addedBy === currentUserId;
  return (
    <li key={item.itemId} className={item.status === 'done' ? 'done' : ''}>
      <label>
        <input
          type="checkbox"
          checked={item.status === 'done'}
          disabled={item.status === 'done'}
          onChange={() => completeItem(item)}
        />
        {item.itemName}
        {item.priority && item.priority !== 'P2' && (
          <Badge tone={item.priority === 'P1' ? 'danger' : 'secondary'} pill strong>
            {item.priority}
          </Badge>
        )}
        {item.dueAt && (
          <Badge tone={overdue ? 'danger' : 'muted'} strong={overdue}>
            due {toDateInputValue(item.dueAt)}
          </Badge>
        )}
      </label>
      {canDelete && (
        <button type="button" className="sidebar-row-delete" title="Delete item" onClick={() => removeItem(item)}>
          &times;
        </button>
      )}
      {attribution && <div className="item-attribution">{attribution}</div>}
      {item.status === 'pending' && (showPriority || showDueDates) && (
        <div className="item-controls">
          {showPriority && (
            <select
              value={item.priority ?? ''}
              onChange={(e) => updateItem(item, { priority: e.target.value || 'P2' })}
            >
              <option value="">Priority…</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          {showDueDates && (
            <input
              type="date"
              value={toDateInputValue(item.dueAt)}
              onChange={(e) => e.target.value && updateItem(item, { due_at: e.target.value })}
            />
          )}
          {showDueDates && item.dueAt && (
            <button type="button" onClick={() => addToCalendar(item)}>
              📅 Add to calendar
            </button>
          )}
        </div>
      )}
    </li>
  );
}
