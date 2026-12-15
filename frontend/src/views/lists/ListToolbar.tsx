/**
 * @file frontend/src/views/lists/ListToolbar.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the lists toolbar's filter checkboxes
 * @description
 * Draws "show completed" and, for an owner, the per-list priorities/due-dates visibility toggles.
 * It reads no state and writes none of its own: the checked values and every change handler are
 * props, so ListsView keeps owning the filter and list settings. The JSX is the view's original
 * toolbar moved here unchanged.
 *
 * @api-declaration
 * ListToolbar — props are the three checked values and the setters/updater each checkbox calls.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

interface ListToolbarProps {
  includeDone: boolean;
  setIncludeDone: (includeDone: boolean) => void;
  selectedListId: string | null;
  isOwner: boolean;
  showPriority: boolean;
  showDueDates: boolean;
  updateListSettings: (patch: { show_priority?: boolean; show_due_dates?: boolean }) => void;
}

export default function ListToolbar({
  includeDone,
  setIncludeDone,
  selectedListId,
  isOwner,
  showPriority,
  showDueDates,
  updateListSettings,
}: ListToolbarProps) {
  return (
    <div className="lists-toolbar">
      <label>
        <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} />
        show completed
      </label>
      {selectedListId && isOwner && (
        <>
          <label>
            <input
              type="checkbox"
              checked={showPriority}
              onChange={(e) => updateListSettings({ show_priority: e.target.checked })}
            />
            priorities
          </label>
          <label>
            <input
              type="checkbox"
              checked={showDueDates}
              onChange={(e) => updateListSettings({ show_due_dates: e.target.checked })}
            />
            due dates
          </label>
        </>
      )}
    </div>
  );
}
