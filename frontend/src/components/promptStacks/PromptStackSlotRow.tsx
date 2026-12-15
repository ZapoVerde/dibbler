/**
 * @file frontend/src/components/promptStacks/PromptStackSlotRow.tsx
 * @stamp 2026-10-28
 * @architectural-role Pure Presentation — one editable prompt-stack slot
 * @description
 * The row reports every edit upward as a patch; the parent owns the draft and dirty state. Marker
 * rows expose a field selector plus label/group/tag controls; custom rows always show their
 * full-screen-capable content field because that content is the slot. Group membership is derived
 * by the parent and passed in, so the opener owns the name input and the closer shows its tag.
 *
 * @api-declaration PromptStackSlotRow — one ordered slot's controls and fields.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { CSSProperties } from 'react';
import type { PromptStackMarkerKey } from '../../api/types';
import { Button } from '../../ui';
import { PromptStackContentField } from './PromptStackContentField';
import {
  MARKER_INFO,
  MARKER_KEYS,
  MARKER_LABELS,
  groupHue,
  isBareSlot,
  slotName,
  type DraftSlot,
  type SlotGroupRun,
} from './slotModel';

interface PromptStackSlotRowProps {
  slot: DraftSlot;
  index: number;
  total: number;
  expanded: boolean;
  readOnly: boolean;
  groupRun: SlotGroupRun | null;
  saving: boolean;
  dirty: boolean;
  saveError: string | null;
  onToggleExpanded: () => void;
  onUpdate: (patch: Partial<DraftSlot>) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
  onToggleGroup: () => void;
  onGroupNameChange: (name: string) => void;
  onSave: () => void;
}

export function PromptStackSlotRow({
  slot,
  index,
  total,
  expanded,
  readOnly,
  groupRun,
  saving,
  dirty,
  saveError,
  onToggleExpanded,
  onUpdate,
  onMove,
  onRemove,
  onToggleGroup,
  onGroupNameChange,
  onSave,
}: PromptStackSlotRowProps) {
  const inGroup = groupRun != null;
  const isOpener = inGroup && index === groupRun.startIndex;
  const isCloser = inGroup && index === groupRun.endIndex;
  const named = inGroup && groupRun.name !== '';
  const hue = named ? groupHue(groupRun.name) : undefined;
  const info = slot.slotType === 'marker' && slot.markerKey ? MARKER_INFO[slot.markerKey] : undefined;

  return (
    <div
      className={[
        'promptstacks-slot',
        slot.enabled ? '' : 'disabled',
        expanded ? 'expanded' : '',
        named ? 'group-member' : '',
        isBareSlot(slot) ? 'bare' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={hue !== undefined ? ({ ['--group-hue' as string]: `${hue}` } as CSSProperties) : undefined}
      title={isBareSlot(slot) ? 'This slot ships without an enclosing tag or named group.' : undefined}
    >
      <div className="promptstacks-slot-head">
        <span className="promptstacks-slot-pos">{index + 1}</span>
        <label className="promptstacks-toggle">
          <input
            type="checkbox"
            checked={slot.enabled}
            disabled={readOnly}
            onChange={(e) => onUpdate({ enabled: e.target.checked })}
          />
          Enabled
        </label>
        <button type="button" className="promptstacks-slot-name" onClick={onToggleExpanded}>
          {slotName(slot)}
        </button>
        {info && (
          <details className="promptstacks-info" onClick={(e) => e.stopPropagation()}>
            <summary aria-label={`About ${slotName(slot)}`}>i</summary>
            <div className="promptstacks-info-pop" role="note">
              {info}
            </div>
          </details>
        )}
        {isCloser && named && <span className="promptstacks-slot-group-close">{`</${groupRun.name}>`}</span>}
        <span className="promptstacks-slot-kind">{slot.slotType === 'marker' ? 'marker' : 'custom'}</span>
        {!readOnly && (
          <div className="promptstacks-slot-actions">
            <Button size="sm" variant="quiet" title="Move up" onClick={() => onMove(-1)} disabled={index === 0}>
              ↑
            </Button>
            <Button size="sm" variant="quiet" title="Move down" onClick={() => onMove(1)} disabled={index === total - 1}>
              ↓
            </Button>
            <Button size="sm" variant="quiet" title="Remove slot" onClick={onRemove}>
              ×
            </Button>
          </div>
        )}
      </div>

      {(expanded || slot.slotType === 'custom') && (
        <div className="promptstacks-slot-body">
          {slot.slotType === 'custom' && (
            <PromptStackContentField
              label="Content"
              value={slot.customContent}
              readOnly={readOnly}
              onChange={(value) => onUpdate({ customContent: value })}
              onSave={onSave}
              saving={saving}
              dirty={dirty}
              saveError={saveError}
            />
          )}

          {slot.slotType === 'marker' && (
            <label>
              Field
              <select
                value={slot.markerKey ?? ''}
                disabled={readOnly}
                onChange={(e) => onUpdate({ markerKey: e.target.value as PromptStackMarkerKey })}
              >
                {MARKER_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {MARKER_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label>
            Label
            <input
              value={slot.label}
              disabled={readOnly}
              placeholder={slot.slotType === 'custom' ? 'Custom block' : undefined}
              onChange={(e) => onUpdate({ label: e.target.value })}
            />
          </label>

          <div className="promptstacks-slot-inline">
            <label className="promptstacks-toggle">
              <input
                type="checkbox"
                checked={slot.tagEnabled}
                disabled={readOnly}
                onChange={(e) => onUpdate({ tagEnabled: e.target.checked })}
              />
              Wrap in &lt;Label&gt;
            </label>
            <label className="promptstacks-toggle">
              <input type="checkbox" checked={inGroup} disabled={readOnly} onChange={onToggleGroup} />
              Group with neighbours
            </label>
            {isOpener ? (
              <label>
                Group name
                <input
                  value={slot.groupName ?? ''}
                  disabled={readOnly}
                  placeholder="Name this group"
                  onChange={(e) => onGroupNameChange(e.target.value)}
                />
              </label>
            ) : (
              inGroup && (
                <span className="promptstacks-group-note">
                  {named ? `Group: ${groupRun.name}` : 'Group: named at the opener'}
                </span>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
