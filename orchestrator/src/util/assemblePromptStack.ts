/**
 * @file orchestrator/src/util/assemblePromptStack.ts
 * @stamp 2026-10-24
 * @architectural-role Pure Function — walks a prompt stack's ordered slots against resolved
 *   context fields and returns the items the model should receive, in that exact order
 * @description
 * This is Dibbler's adaptation of BigImagine's proven "Monolithic" Prompt Stack assembler. It is a
 * pure function of (fields, slots): no Postgres, no settings, no LLM. The server-side resolver in
 * server/promptAssembly/promptStack.ts reads a chat's stack rows and resolves each marker's live
 * value, then hands both in here. Keeping assembly pure is what lets the editor, the live turn,
 * and a future preview surface render the same bytes without drifting.
 *
 * Every marker is a string source, including recent_history. That is deliberate: rendering the
 * conversation into the ordered context block is what allows history to sit at any persisted slot
 * position while the whole stack still reaches the model as one system block. It also matches the
 * BigImagine reference, where all marker-backed messages are role 'system'.
 *
 * Custom slots are context text too. Role-bearing custom user/assistant blocks are deliberately
 * not supported in this first version: putting them at arbitrary positions would require multiple
 * provider messages and would break the one-system-block contract every adapter here relies on.
 *
 * `tagEnabled` wraps one slot in HTML-style tags named after its friendly label, and a contiguous
 * run of slots sharing the same non-empty `groupName` is wrapped in one set of tags (first rendered
 * member opens, last rendered member closes). Both are hints to the model, not real HTML. Off by
 * default, so a stack without them assembles byte-identically to a plain ordered join.
 *
 * @api-declaration
 * MarkerKey — the closed context-source vocabulary this version resolves.
 * PromptStackFields — one rendered string per marker (absent = nothing to emit).
 * PromptStackSlot — one prompt_stack_slots row's assembly-relevant fields.
 * assemblePromptStack(fields, slots) — ordered PromptStackItem[]; skips disabled/empty slots.
 * assemblePromptStackText(fields, slots) — the same items joined with blank lines.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { LlmMessage } from '../io/llm/types.js';

export type MarkerKey = 'date' | 'system' | 'workspace_memory' | 'chat_memory' | 'recent_history';

export type PromptStackFields = Partial<Record<MarkerKey, string>>;

export interface PromptStackSlot {
  slotType: 'marker' | 'custom';
  /** Set (and meaningful) only when slotType === 'marker'. */
  markerKey?: string;
  enabled: boolean;
  /** Set (and meaningful) only when slotType === 'custom'. */
  customContent?: string;
  /** Optional display name. Assembly-relevant only when tagEnabled or a group is active, because
   *  it names the wrapper tag; otherwise cosmetic. */
  label?: string;
  /** Wrap this slot's content in <Friendly Name>…</Friendly Name>. */
  tagEnabled?: boolean;
  /** Every member of a contiguous run carries the same group name; the first rendered member
   *  opens the group, the last rendered member closes it. */
  groupName?: string;
}

export interface PromptStackItem extends LlmMessage {
  /** Present only for a marker slot, so the preview can say what resolved this item. */
  markerKey?: MarkerKey;
  /** The slot's display label, if it had one. */
  label?: string;
}

export const MARKER_LABELS: Record<MarkerKey, string> = {
  date: 'Current Date & Time',
  system: 'System Prompt',
  workspace_memory: 'Workspace Memory',
  chat_memory: 'Chat Memory',
  recent_history: 'Recent History',
};

export const MARKER_KEYS: MarkerKey[] = ['date', 'system', 'workspace_memory', 'chat_memory', 'recent_history'];

export function isMarkerKey(value: string): value is MarkerKey {
  return (MARKER_KEYS as string[]).includes(value);
}

/** Trimmed, internal whitespace collapsed, literal < / > stripped so a name cannot forge nested
 *  tags. Empty after sanitizing means the caller emits no tag. */
export function sanitizeTagName(raw: string): string {
  return raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** The friendly name a slot is shown under, and the name its wrapper tag uses: an explicit label
 *  wins; marker slots fall back to the marker's display name; custom slots to "Custom block". */
export function slotTagName(slot: Pick<PromptStackSlot, 'slotType' | 'markerKey' | 'label'>): string {
  const raw =
    slot.label?.trim() ||
    (slot.slotType === 'marker'
      ? MARKER_LABELS[slot.markerKey as MarkerKey] ?? slot.markerKey ?? ''
      : 'Custom block');
  return sanitizeTagName(raw);
}

export function wrapSlotContent(
  content: string,
  slot: Pick<PromptStackSlot, 'slotType' | 'markerKey' | 'label' | 'tagEnabled'>,
): string {
  if (!slot.tagEnabled) return content;
  const name = slotTagName(slot);
  if (!name) return content;
  return `<${name}>\n${content}\n</${name}>`;
}

export interface GroupRun {
  /** Sanitized, non-empty group name. */
  name: string;
  /** Index of the run's opener (first member). */
  startIndex: number;
  /** Index of the run's closer (last member). */
  endIndex: number;
}

export function groupRuns(slots: Array<Pick<PromptStackSlot, 'groupName'>>): GroupRun[] {
  const runs: GroupRun[] = [];
  let i = 0;
  while (i < slots.length) {
    const name = slots[i]!.groupName ? sanitizeTagName(slots[i]!.groupName!) : '';
    if (!name) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < slots.length && slots[j]!.groupName && sanitizeTagName(slots[j]!.groupName!) === name) {
      j++;
    }
    runs.push({ name, startIndex: i, endIndex: j - 1 });
    i = j;
  }
  return runs;
}

/** Attach group open/close tags to the first/last *rendered* member of each run. Disabled or empty
 *  members keep their position but render nothing, so the tags wrap exactly what ships. */
export function groupTagsForRendered(
  slots: PromptStackSlot[],
  renderedIndices: number[],
): Map<number, { open?: string; close?: string }> {
  const tags = new Map<number, { open?: string; close?: string }>();
  for (const run of groupRuns(slots)) {
    const members = renderedIndices.filter((i) => i >= run.startIndex && i <= run.endIndex);
    if (members.length === 0) continue;
    const first = members[0]!;
    const last = members[members.length - 1]!;
    tags.set(first, { ...(tags.get(first) ?? {}), open: `<${run.name}>` });
    tags.set(last, { ...(tags.get(last) ?? {}), close: `</${run.name}>` });
  }
  return tags;
}

export function assemblePromptStack(fields: PromptStackFields, slots: PromptStackSlot[]): PromptStackItem[] {
  const items: PromptStackItem[] = [];
  const renderedIndices: number[] = [];

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    if (!slot.enabled) continue;

    if (slot.slotType === 'custom') {
      if (!slot.customContent) continue;
      renderedIndices.push(i);
      items.push({
        role: 'system',
        content: wrapSlotContent(slot.customContent, slot),
        label: slot.label,
      });
      continue;
    }

    const markerKey = slot.markerKey as MarkerKey | undefined;
    if (!markerKey || !isMarkerKey(markerKey)) continue;
    const value = fields[markerKey];
    if (!value) continue;
    renderedIndices.push(i);
    items.push({
      role: 'system',
      content: wrapSlotContent(value, slot),
      markerKey,
      label: slot.label,
    });
  }

  const groupTags = groupTagsForRendered(slots, renderedIndices);
  for (let m = 0; m < items.length; m++) {
    const tags = groupTags.get(renderedIndices[m]!);
    if (!tags) continue;
    const { open, close } = tags;
    items[m] = {
      ...items[m]!,
      content: `${open ? `${open}\n` : ''}${items[m]!.content}${close ? `\n${close}` : ''}`,
    };
  }

  return items;
}

export function assemblePromptStackText(fields: PromptStackFields, slots: PromptStackSlot[]): string {
  return assemblePromptStack(fields, slots)
    .map((item) => item.content)
    .join('\n\n');
}
