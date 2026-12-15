/**
 * @file frontend/src/hooks/usePromptStackDraft.ts
 * @stamp 2026-10-28
 * @architectural-role Stateful Owner — selected prompt-stack draft and save lifecycle
 * @description
 * Owns the editable draft, dirty/saved flags, save lock, and save/discard actions. Refresh or
 * default-flag updates never replace the draft; a save captures a snapshot and only re-seeds the
 * draft when no newer edits arrived while the request was in flight. The view remains responsible
 * for library operations and navigation guards.
 *
 * @api-declaration usePromptStackDraft({selected, apiKey, setStacks, setError}) — draft state,
 *   slot mutations, save/discard, expanded row.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP tool call, React state)
 *     state_ownership: [draft name/slots, dirty/saved/busy/expanded]
 *     external_io:     [orchestrator tool API]
 */

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ApiError, callTool } from '../api/client';
import type { PromptStack } from '../api/types';
import {
  moveSlotAt,
  toDraftSlot,
  toWireSlot,
  type DraftSlot,
} from '../components/promptStacks/slotModel';

interface Args {
  selected: PromptStack | null;
  apiKey: string | null;
  setStacks: Dispatch<SetStateAction<PromptStack[] | null>>;
  setError: (message: string) => void;
}

export function usePromptStackDraft({ selected, apiKey, setStacks, setError }: Args) {
  const [draftName, setDraftName] = useState('');
  const [draftSlots, setDraftSlots] = useState<DraftSlot[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);

  const draftRef = useRef({ name: draftName, slots: draftSlots });
  draftRef.current = { name: draftName, slots: draftSlots };
  const selectedIdRef = useRef<string | null>(selected?.stackId ?? null);
  selectedIdRef.current = selected?.stackId ?? null;

  // Seed only when the selected stack changes. A save/default response that replaces the library
  // object must not erase edits made while the request was in flight.
  useEffect(() => {
    if (!selected) {
      setDraftName('');
      setDraftSlots([]);
      setBusy(false);
      setDirty(false);
      return;
    }
    setDraftName(selected.name);
    setDraftSlots(selected.slots.map(toDraftSlot));
    setExpanded(null);
    setDirty(false);
    setSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.stackId]);

  function mutate(next: DraftSlot[]) {
    setDraftSlots(next);
    setDirty(true);
    setSaved(false);
  }

  function setName(name: string) {
    setDraftName(name);
    setDirty(true);
    setSaved(false);
  }

  function updateSlot(index: number, patch: Partial<DraftSlot>) {
    mutate(draftSlots.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)));
  }

  function moveSlot(index: number, direction: -1 | 1) {
    mutate(moveSlotAt(draftSlots, index, direction));
    setExpanded(index + direction);
  }

  async function save() {
    if (!selected || selected.isBuiltin || busy) return;
    if (!draftName.trim()) {
      setError('Give the stack a name first.');
      return;
    }
    if (draftSlots.length === 0) {
      setError('A prompt stack needs at least one slot.');
      return;
    }
    if (draftSlots.some((slot) => slot.slotType === 'custom' && !slot.customContent.trim())) {
      setError('Every custom block needs content — fill it in or remove the slot.');
      return;
    }

    const snapshot = { name: draftName, slots: draftSlots };
    setBusy(true);
    setError('');
    try {
      const updated = await callTool<PromptStack & { found?: boolean }>(
        'update_prompt_stack',
        { stackId: selected.stackId, name: snapshot.name.trim(), slots: snapshot.slots.map(toWireSlot) },
        apiKey,
      );
      if (updated.found === false) throw new Error('prompt stack no longer exists');
      setStacks(
        (current) =>
          current?.map((stack) =>
            stack.stackId === updated.stackId
              ? { ...updated, isBuiltin: stack.isBuiltin, isDefault: stack.isDefault }
              : stack,
          ) ?? current,
      );

      // A selection change during save must not overwrite the newly selected stack's draft.
      if (selectedIdRef.current !== selected.stackId) return;

      const latest = draftRef.current;
      const unchanged =
        latest.name === snapshot.name && JSON.stringify(latest.slots) === JSON.stringify(snapshot.slots);
      if (unchanged) {
        setDraftName(updated.name);
        setDraftSlots(updated.slots.map(toDraftSlot));
        setDirty(false);
        setSaved(true);
      } else {
        setDirty(true);
        setSaved(false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save prompt stack');
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    if (!selected || !dirty) return;
    if (!window.confirm('Discard all unsaved changes to this prompt stack?')) return;
    setDraftName(selected.name);
    setDraftSlots(selected.slots.map(toDraftSlot));
    setDirty(false);
    setSaved(false);
    setError('');
  }

  return {
    draftName,
    setName,
    draftSlots,
    setDraftSlots,
    dirty,
    saved,
    busy,
    expanded,
    setExpanded,
    mutate,
    updateSlot,
    moveSlot,
    save,
    discard,
  };
}
