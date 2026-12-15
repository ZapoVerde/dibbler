/**
 * @file frontend/src/components/promptStacks/stackAnalysisText.ts
 * @stamp 2026-10-28
 * @architectural-role Pure Function — literal human-readable draft analysis
 * @description
 * Includes every draft slot, including disabled ones and unsaved edits. Markers remain unresolved
 * placeholders because no chat context is fetched and no model is called. This is the editor's
 * copyable answer to "what have I actually configured?" before a chat exists.
 *
 * @api-declaration stackAnalysisText(name, slots) — complete plain text.
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { MARKER_INFO, sanitizeGroupName, slotName, type DraftSlot } from './slotModel';

export function stackAnalysisText(name: string, slots: DraftSlot[]): string {
  return [
    `Prompt stack: ${name}`,
    'Literal editor draft (includes unsaved edits and disabled slots).',
    'Markers are unresolved placeholders. No chat context was fetched and no model was called.',
    `Slots in order: ${slots.length}`,
    ...slots.map((slot, index) => {
      const group = slot.groupName === undefined ? '(not set)' : sanitizeGroupName(slot.groupName) || '(grouped, unnamed)';
      return [
        '',
        `--- Slot ${index + 1}: ${slotName(slot)} ---`,
        `Type: ${slot.slotType}; enabled: ${slot.enabled ? 'yes' : 'no (disabled)'}`,
        slot.slotType === 'marker' && slot.markerKey ? `Marker: ${slot.markerKey}` : '',
        slot.slotType === 'marker' && slot.markerKey ? `What it is: ${MARKER_INFO[slot.markerKey]}` : '',
        `Tag wrapping: ${slot.tagEnabled ? 'enabled' : 'disabled'}`,
        `Group: ${group}`,
        slot.slotType === 'custom'
          ? `Custom text (verbatim):\n${slot.customContent}\n[End custom text]`
          : 'Marker content is resolved at turn time.',
      ]
        .filter(Boolean)
        .join('\n');
    }),
  ].join('\n');
}
