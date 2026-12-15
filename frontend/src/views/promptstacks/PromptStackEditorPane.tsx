/**
 * @file frontend/src/views/promptstacks/PromptStackEditorPane.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the prompt-stack detail and editor pane
 * @description
 * The right-hand pane of the Prompt Stacks tab: back button, error banner, empty state, and the
 * selected stack's header, read-only notice, assembly hint, slot rows and add controls. It holds
 * no draft state and performs no IO — the view owns the draft, the save lock and the library
 * actions, and supplies every value and handler here. Slot edits arrive as index-based callbacks
 * so the slot-model mutations stay in the view, exactly where they were before the split.
 *
 * @api-declaration PromptStackEditorPane — selected stack's editor, or the empty/error surface.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { PromptStack, PromptStackMarkerKey } from '../../api/types';
import type { DraftSlot, SlotGroupRun } from '../../components/promptStacks/slotModel';
import { PromptStackAddSlots } from './PromptStackAddSlots';
import { PromptStackEditorHead } from './PromptStackEditorHead';
import { PromptStackSlotList } from './PromptStackSlotList';

interface PromptStackEditorPaneProps {
  selected: PromptStack | null;
  error: string;
  readOnly: boolean;
  busy: boolean;
  dirty: boolean;
  saved: boolean;
  copied: boolean;
  draftName: string;
  draftSlots: DraftSlot[];
  groupRuns: SlotGroupRun[];
  expanded: number | null;
  onBack: () => void;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onDelete: () => void;
  onClone: () => void;
  onCopyAnalysis: () => void;
  onSetDefault: () => void;
  onToggleExpanded: (index: number) => void;
  onUpdateSlot: (index: number, patch: Partial<DraftSlot>) => void;
  onMoveSlot: (index: number, direction: -1 | 1) => void;
  onRemoveSlot: (index: number) => void;
  onToggleGroup: (index: number) => void;
  onGroupNameChange: (index: number, name: string) => void;
  onAddMarker: (key: PromptStackMarkerKey) => void;
  onAddCustom: () => void;
}

export function PromptStackEditorPane({
  selected,
  error,
  readOnly,
  busy,
  dirty,
  saved,
  copied,
  draftName,
  draftSlots,
  groupRuns,
  expanded,
  onBack,
  onNameChange,
  onSave,
  onDiscard,
  onDelete,
  onClone,
  onCopyAnalysis,
  onSetDefault,
  onToggleExpanded,
  onUpdateSlot,
  onMoveSlot,
  onRemoveSlot,
  onToggleGroup,
  onGroupNameChange,
  onAddMarker,
  onAddCustom,
}: PromptStackEditorPaneProps) {
  return (
    <section className="promptstacks-editor">
      <button type="button" className="promptstacks-back" onClick={onBack}>
        ← Prompt Stacks
      </button>
      {error && <div className="error-banner">{error}</div>}
      {!selected && <div className="empty-state">Pick a prompt stack, or create a new one.</div>}
      {selected && (
        <>
          <PromptStackEditorHead
            draftName={draftName}
            readOnly={readOnly}
            busy={busy}
            dirty={dirty}
            saved={saved}
            copied={copied}
            isDefault={selected.isDefault}
            onNameChange={onNameChange}
            onSave={onSave}
            onDiscard={onDiscard}
            onDelete={onDelete}
            onClone={onClone}
            onCopyAnalysis={onCopyAnalysis}
            onSetDefault={onSetDefault}
          />
          {readOnly && (
            <div className="promptstacks-readonly">
              Built-in prompt stacks are read-only. <strong>Clone to edit</strong> creates an editable copy.
            </div>
          )}
          <p className="promptstacks-hint">
            Slots are assembled top to bottom, exactly once, in this order. Disabled and empty slots are
            skipped. Chat Memory is a digest of history that rolled out of view; Recent History is the live
            transcript. Click <span className="promptstacks-info-glyph">i</span> next to a marker for its exact
            runtime meaning.
          </p>
          <PromptStackSlotList
            draftSlots={draftSlots}
            expanded={expanded}
            readOnly={readOnly}
            groupRuns={groupRuns}
            busy={busy}
            dirty={dirty}
            error={error}
            onToggleExpanded={onToggleExpanded}
            onUpdateSlot={onUpdateSlot}
            onMoveSlot={onMoveSlot}
            onRemoveSlot={onRemoveSlot}
            onToggleGroup={onToggleGroup}
            onGroupNameChange={onGroupNameChange}
            onSave={onSave}
          />
          {!readOnly && <PromptStackAddSlots onAddMarker={onAddMarker} onAddCustom={onAddCustom} />}
        </>
      )}
    </section>
  );
}
