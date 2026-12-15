/**
 * @file plugins/prompt-stacks/src/slotRows.ts
 * @stamp 2026-10-24
 * @architectural-role Pure Function — wire validation and row mapping for prompt-stack slots
 * @description
 * One ordered slot array is the whole editable unit: create/update accept it, get returns it. This
 * module owns the shape checks shared by those tools so a malformed slot is rejected before any
 * SQL runs, and maps database rows back to the camelCase wire shape the frontend already uses.
 *
 * Marker keys are validated against the assembler's closed vocabulary (util/assemblePromptStack)
 * so a typo is a loud validation error rather than a slot that silently renders nothing.
 *
 * @api-declaration
 * SlotInput — one caller-supplied slot.
 * SlotRow — one prompt_stack_slots row.
 * isSlotInputArray(value) — validates the whole ordered array.
 * slotInputToInsertParams(slot, stackId, position) — positional SQL parameters.
 * slotRowToWire(row) — camelCase response shape.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { isMarkerKey } from '@dibbler/orchestrator/assemble-prompt-stack';

export interface SlotInput {
  slotType: 'marker' | 'custom';
  markerKey?: string;
  enabled?: boolean;
  label?: string | null;
  tagEnabled?: boolean;
  groupName?: string | null;
  customContent?: string;
}

export interface SlotRow {
  slot_id: string;
  position: number;
  slot_type: string;
  marker_key: string | null;
  enabled: boolean;
  label: string | null;
  tag_enabled: boolean;
  group_name: string | null;
  custom_content: string | null;
}

export interface SlotWire {
  slotId: string;
  position: number;
  slotType: 'marker' | 'custom';
  markerKey: string | null;
  enabled: boolean;
  label: string | null;
  tagEnabled: boolean;
  groupName: string | null;
  customContent: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNullableString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string';
}

export function isSlotInput(value: unknown): value is SlotInput {
  if (!isRecord(value)) return false;
  if (value.slotType !== 'marker' && value.slotType !== 'custom') return false;
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false;
  if (!isNullableString(value.label) || !isNullableString(value.groupName)) return false;
  if (value.tagEnabled !== undefined && typeof value.tagEnabled !== 'boolean') return false;

  if (value.slotType === 'marker') {
    if (typeof value.markerKey !== 'string' || !isMarkerKey(value.markerKey)) return false;
    if (value.customContent !== undefined && value.customContent !== null) return false;
    return true;
  }

  if (typeof value.customContent !== 'string' || value.customContent.trim() === '') return false;
  if (value.markerKey !== undefined && value.markerKey !== null) return false;
  return true;
}

export function isSlotInputArray(value: unknown): value is SlotInput[] {
  return Array.isArray(value) && value.every(isSlotInput);
}

export function slotInputToInsertParams(slot: SlotInput, stackId: string, position: number): unknown[] {
  const isMarker = slot.slotType === 'marker';
  return [
    stackId,
    position,
    slot.slotType,
    isMarker ? slot.markerKey : null,
    slot.enabled ?? true,
    slot.label ?? null,
    slot.tagEnabled ?? false,
    slot.groupName ?? null,
    isMarker ? null : slot.customContent,
  ];
}

export function slotRowToWire(row: SlotRow): SlotWire {
  return {
    slotId: row.slot_id,
    position: row.position,
    slotType: row.slot_type as 'marker' | 'custom',
    markerKey: row.marker_key,
    enabled: row.enabled,
    label: row.label,
    tagEnabled: row.tag_enabled,
    groupName: row.group_name,
    customContent: row.custom_content,
  };
}
