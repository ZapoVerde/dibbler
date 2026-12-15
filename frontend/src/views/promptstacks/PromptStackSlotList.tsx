/**
 * @file frontend/src/views/promptstacks/PromptStackSlotList.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the ordered slot rows of a prompt stack
 * @description
 * Maps the draft slots to PromptStackSlotRow in their assembly order and resolves each row's
 * contiguous group run. It owns no draft state: every edit is reported upward with the row's
 * index, and the view applies the corresponding slotModel mutation. The save error is shown only
 * on editable stacks, as before.
 *
 * @api-declaration PromptStackSlotList — draft slots with their index-based edit callbacks.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { PromptStackSlotRow } from '../../components/promptStacks/PromptStackSlotRow';
import type { DraftSlot, SlotGroupRun } from '../../components/promptStacks/slotModel';

interface PromptStackSlotListProps {
  draftSlots: DraftSlot[];
  expanded: number | null;
  readOnly: boolean;
  groupRuns: SlotGroupRun[];
  busy: boolean;
  dirty: boolean;
  error: string;
  onToggleExpanded: (index: number) => void;
  onUpdateSlot: (index: number, patch: Partial<DraftSlot>) => void;
  onMoveSlot: (index: number, direction: -1 | 1) => void;
  onRemoveSlot: (index: number) => void;
  onToggleGroup: (index: number) => void;
  onGroupNameChange: (index: number, name: string) => void;
  onSave: () => void;
}

export function PromptStackSlotList({
  draftSlots,
  expanded,
  readOnly,
  groupRuns,
  busy,
  dirty,
  error,
  onToggleExpanded,
  onUpdateSlot,
  onMoveSlot,
  onRemoveSlot,
  onToggleGroup,
  onGroupNameChange,
  onSave,
}: PromptStackSlotListProps) {
  return (
    <div className="promptstacks-slots">
      {draftSlots.map((slot, index) => (
        <PromptStackSlotRow
          key={index}
          slot={slot}
          index={index}
          total={draftSlots.length}
          expanded={expanded === index}
          readOnly={readOnly}
          groupRun={groupRuns.find((run) => index >= run.startIndex && index <= run.endIndex) ?? null}
          saving={busy}
          dirty={dirty}
          saveError={readOnly ? null : error || null}
          onToggleExpanded={() => onToggleExpanded(index)}
          onUpdate={(patch) => onUpdateSlot(index, patch)}
          onMove={(direction) => onMoveSlot(index, direction)}
          onRemove={() => onRemoveSlot(index)}
          onToggleGroup={() => onToggleGroup(index)}
          onGroupNameChange={(name) => onGroupNameChange(index, name)}
          onSave={onSave}
        />
      ))}
    </div>
  );
}
