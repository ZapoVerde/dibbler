/**
 * @file frontend/src/components/promptStacks/slotModel.ts
 * @stamp 2026-10-28
 * @architectural-role Pure Function — prompt-stack editor draft shapes, naming, and grouping
 * @description
 * The editor works on a local draft slot shape (all optional display fields normalized to empty
 * strings) and converts to the plugin's wire shape only on save. Keeping those conversions here
 * means the view, the slot row, and the verify-able mapping all agree on what a valid slot is.
 *
 * Grouping mirrors the server's contiguous-run rule: the first member of a run is its opener (and
 * owns the name input), the last is its closer. `groupRunsDisplay` keeps unnamed runs visible so
 * "toggle on, then type a name" works in the editor even before the run is valid.
 *
 * @api-declaration
 * MARKER_LABELS / MARKER_INFO / MARKER_KEYS — the closed vocabulary and its explanations.
 * DraftSlot — the editable slot shape.
 * markerSlot / customSlot / starterSlots — new-slot factories.
 * toDraftSlot / toWireSlot / slotName — conversions and display naming.
 * moveSlotAt / toggleSlotGroup / setSlotGroupName — draft ordering and grouping mutations.
 * groupRunsDisplay / groupHue / isBareSlot — display-only group and coverage model.
 * uniqueStackName — deduplicated clone/create naming.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { PromptStackMarkerKey, PromptStackSlot } from '../../api/types';

export const MARKER_LABELS: Record<PromptStackMarkerKey, string> = {
  date: 'Current Date & Time',
  system: 'System Prompt',
  workspace_memory: 'Workspace Memory',
  chat_memory: 'Chat Memory',
  recent_history: 'Recent History',
};

/** Plain-language explanations shown by the slot-row (i) control. These describe runtime
 *  behaviour, not just labels — especially the chat-memory vs recent-history distinction. */
export const MARKER_INFO: Record<PromptStackMarkerKey, string> = {
  date: 'The current weekday, date, and local time in the deployment timezone. Recomputed every turn. Without this slot, date-aware tools may misread “today”.',
  system:
    'The chat’s own system prompt from Chat Settings, including any instruction set copied into it. This is not stack-wide guidance — use a custom block for that. Empty means this slot renders nothing.',
  workspace_memory:
    'Durable notes about this workspace, extracted when a chat is archived. These rows are per user, not shared across workspace members.',
  chat_memory:
    'A per-chat running digest of key ideas that have rolled out of the live history window. This is not raw conversation; call recall_chat_history for exact wording. Empty for a new chat.',
  recent_history:
    'The last N turn pairs from this chat, rendered as a labelled transcript. Includes the current user turn. When this slot renders, the conversation is not also sent as separate messages.',
};

export const MARKER_KEYS = Object.keys(MARKER_LABELS) as PromptStackMarkerKey[];

export interface DraftSlot {
  slotType: 'marker' | 'custom';
  markerKey: PromptStackMarkerKey | null;
  enabled: boolean;
  label: string;
  tagEnabled: boolean;
  groupName: string | undefined;
  customContent: string;
}

export function markerSlot(markerKey: PromptStackMarkerKey): DraftSlot {
  return {
    slotType: 'marker',
    markerKey,
    enabled: true,
    label: '',
    tagEnabled: false,
    groupName: undefined,
    customContent: '',
  };
}

export function customSlot(): DraftSlot {
  return {
    slotType: 'custom',
    markerKey: null,
    enabled: true,
    label: '',
    tagEnabled: false,
    groupName: undefined,
    customContent: '',
  };
}

export function starterSlots(): DraftSlot[] {
  return MARKER_KEYS.map(markerSlot);
}

export function toDraftSlot(slot: PromptStackSlot): DraftSlot {
  return {
    slotType: slot.slotType,
    markerKey: slot.markerKey,
    enabled: slot.enabled,
    label: slot.label ?? '',
    tagEnabled: slot.tagEnabled,
    groupName: slot.groupName ?? undefined,
    customContent: slot.customContent ?? '',
  };
}

export function toWireSlot(slot: DraftSlot) {
  return {
    slotType: slot.slotType,
    ...(slot.slotType === 'marker' ? { markerKey: slot.markerKey } : { customContent: slot.customContent }),
    enabled: slot.enabled,
    label: slot.label.trim() || null,
    tagEnabled: slot.tagEnabled,
    groupName: slot.groupName?.trim() || null,
  };
}

export function slotName(slot: DraftSlot): string {
  if (slot.label.trim()) return slot.label.trim();
  if (slot.slotType === 'custom') return 'Custom block';
  return slot.markerKey ? MARKER_LABELS[slot.markerKey] : 'Unknown marker';
}

export function moveSlotAt(slots: DraftSlot[], index: number, direction: -1 | 1): DraftSlot[] {
  const target = index + direction;
  if (target < 0 || target >= slots.length) return slots;
  const next = slots.slice();
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export function sanitizeGroupName(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

export interface SlotGroupRun {
  /** Sanitized group name ('' while the opener is mid-edit — such a run emits no tags yet). */
  name: string;
  startIndex: number;
  endIndex: number;
}

/** Contiguous group runs, unnamed included so the editor can show the opener's name box while a
 *  newly toggled group has not been named yet. This mirrors the server's groupRuns rule. */
export function groupRunsDisplay(slots: DraftSlot[]): SlotGroupRun[] {
  const runs: SlotGroupRun[] = [];
  let i = 0;
  while (i < slots.length) {
    if (slots[i]!.groupName === undefined) {
      i++;
      continue;
    }
    const name = sanitizeGroupName(slots[i]!.groupName);
    let j = i + 1;
    while (j < slots.length && slots[j]!.groupName !== undefined && sanitizeGroupName(slots[j]!.groupName) === name) j++;
    runs.push({ name, startIndex: i, endIndex: j - 1 });
    i = j;
  }
  return runs;
}

/** Stable non-red hue for a group name; red is reserved for the bare-slot coverage warning. */
export function groupHue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 1000;
  return 20 + (h % 320);
}

function contentIsWrapped(content: string): boolean {
  let remaining = content.trim();
  const pairRe = /<([^<>]+)>[\s\S]*?<\/\1>/gi;
  let changed = true;
  while (changed) {
    changed = false;
    remaining = remaining.replace(pairRe, () => {
      changed = true;
      return '';
    });
  }
  return remaining.trim() === '';
}

/** An enabled slot whose content ships with no enclosing tags. Marker content is resolved
 *  server-side, so only the tag/group rules can cover it here. */
export function isBareSlot(slot: DraftSlot): boolean {
  if (!slot.enabled || slot.slotType === 'marker') return false;
  if (slot.tagEnabled) return false;
  if (sanitizeGroupName(slot.groupName)) return false;
  const content = slot.customContent.trim();
  if (!content) return false;
  return !contentIsWrapped(content);
}

/** Toggle one slot in/out of a contiguous group. Joining copies an adjacent run's name; starting
 *  a new run uses '' so the opener's name box appears immediately. */
export function toggleSlotGroup(slots: DraftSlot[], index: number): DraftSlot[] {
  const next = slots.slice();
  const slot = next[index]!;
  if (slot.groupName !== undefined) {
    next[index] = { ...slot, groupName: undefined };
    return next;
  }
  const prevName = index > 0 ? next[index - 1]!.groupName : undefined;
  const nextName = index < next.length - 1 ? next[index + 1]!.groupName : undefined;
  next[index] = { ...slot, groupName: prevName ?? nextName ?? '' };
  return next;
}

/** Editing the opener's name propagates across the whole run, so every member keeps the same
 *  groupName and the contiguous-run model stays intact. */
export function setSlotGroupName(slots: DraftSlot[], index: number, name: string): DraftSlot[] {
  const run = groupRunsDisplay(slots).find((r) => index >= r.startIndex && index <= r.endIndex);
  return slots.map((slot, i) =>
    run && i >= run.startIndex && i <= run.endIndex ? { ...slot, groupName: name } : slot,
  );
}

/** Case-insensitive dedup for create/clone names. `base` is preserved when free; otherwise
 *  `base 2`, `base 3`, … (BI uses the same shape for clones). */
export function uniqueStackName(base: string, existingNames: string[]): string {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  const trimmed = base.trim();
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  let n = 2;
  while (taken.has(`${trimmed} ${n}`.toLowerCase())) n++;
  return `${trimmed} ${n}`;
}
