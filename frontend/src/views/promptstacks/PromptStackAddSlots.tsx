/**
 * @file frontend/src/views/promptstacks/PromptStackAddSlots.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the add-marker and add-custom-block controls
 * @description
 * The two controls under an editable stack's slot list. The marker select resets itself after a
 * pick, so the same marker can be added twice. It reports the chosen marker key or a bare
 * "custom block" upward; the view appends the slot and opens the new row.
 *
 * @api-declaration PromptStackAddSlots — marker select and custom-block button.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { PromptStackMarkerKey } from '../../api/types';
import { MARKER_KEYS, MARKER_LABELS } from '../../components/promptStacks/slotModel';
import { Button } from '../../ui';

interface PromptStackAddSlotsProps {
  onAddMarker: (key: PromptStackMarkerKey) => void;
  onAddCustom: () => void;
}

export function PromptStackAddSlots({ onAddMarker, onAddCustom }: PromptStackAddSlotsProps) {
  return (
    <div className="promptstacks-add">
      <select
        defaultValue=""
        onChange={(e) => {
          const key = e.target.value;
          if (!key) return;
          onAddMarker(key as PromptStackMarkerKey);
          e.currentTarget.value = '';
        }}
      >
        <option value="">+ Add marker slot…</option>
        {MARKER_KEYS.map((key) => (
          <option key={key} value={key}>
            {MARKER_LABELS[key]}
          </option>
        ))}
      </select>
      <Button variant="outline-create" onClick={onAddCustom}>
        + Custom block
      </Button>
    </div>
  );
}
