/**
 * @file frontend/src/views/PromptStacksView.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — Prompt Stacks editor composition and library actions
 * @description
 * A Prompt-Manager-style editor over plugins/prompt-stacks: a stack library and an ordered slot
 * list the user can reorder, toggle, re-field, wrap, group, or extend. Edits stay local until Save
 * sends one whole-array update. The draft/save lifecycle lives in usePromptStackDraft; this file
 * owns the library, navigation guards, mobile pane, and read-only/clone behavior.
 *
 * The editor's markup lives in views/promptstacks/ so this file stays the composition and action
 * owner: PromptStackEditorPane (with its head, slot list and add controls) renders the selected
 * stack from props, and every slot mutation stays here where the draft is. Group runs are derived
 * by slotModel.groupRunsDisplay, as before.
 *
 * The live resolved preview lives in Chat Settings, where a real chat's params/history exist. This
 * view offers a copyable literal draft analysis instead, so the stack can be inspected before any
 * chat exists and without saving first.
 *
 * @api-declaration PromptStacksView — the Prompt Stacks tab.
 * @contract
 *   assertions:
 *     purity:          impure (React state, browser dialogs, clipboard, tab-work registry)
 *     state_ownership: [library list/selection, mobile pane, copied flag]
 *     external_io:     [clipboard, tab-work registry, toast store]
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, callTool } from '../api/client';
import type { PromptStack } from '../api/types';
import { PromptStackListPane } from '../components/promptStacks/PromptStackListPane';
import { stackAnalysisText } from '../components/promptStacks/stackAnalysisText';
import {
  customSlot,
  groupRunsDisplay,
  markerSlot,
  setSlotGroupName,
  starterSlots,
  toggleSlotGroup,
  toWireSlot,
  uniqueStackName,
} from '../components/promptStacks/slotModel';
import { usePromptStackDraft } from '../hooks/usePromptStackDraft';
import { useTabWork } from '../hooks/useTabWork';
import { confirmDialog, promptDialog, showToast } from '../ui';
import { PromptStackEditorPane } from './promptstacks/PromptStackEditorPane';
import './PromptStacksView.css';

interface PromptStacksViewProps {
  apiKey: string | null;
  tabId?: string;
}

export default function PromptStacksView({ apiKey, tabId }: PromptStacksViewProps) {
  const [stacks, setStacks] = useState<PromptStack[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);
  const selected = stacks?.find((stack) => stack.stackId === selectedId) ?? null;
  const readOnly = selected?.isBuiltin ?? false;
  const {
    draftName,
    setName,
    draftSlots,
    dirty,
    saved,
    busy: draftBusy,
    expanded,
    setExpanded,
    mutate,
    updateSlot,
    moveSlot,
    save,
    discard,
  } = usePromptStackDraft({ selected, apiKey, setStacks, setError });
  const busy = libraryBusy || draftBusy;
  const groupRuns = groupRunsDisplay(draftSlots);
  useTabWork(tabId, dirty, busy);
  const load = useCallback(
    async (preferredId?: string) => {
      try {
        const rows = await callTool<PromptStack[]>('get_prompt_stacks', {}, apiKey);
        setStacks(rows);
        setSelectedId((current) => {
          const target = preferredId ?? current;
          return target && rows.some((row) => row.stackId === target) ? target : (rows[0]?.stackId ?? null);
        });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'failed to load prompt stacks');
      }
    },
    [apiKey],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function confirmDiscard(): Promise<boolean> {
    if (!dirty) return true;
    return confirmDialog({
      title: 'Discard unsaved changes?',
      body: 'This prompt stack has edits that have not been saved.',
      confirmLabel: 'Discard',
      danger: true,
    });
  }
  async function selectStack(id: string) {
    if (id === selectedId) return;
    if (!(await confirmDiscard())) return;
    setSelectedId(id);
    setError('');
    setMobileShowEditor(true);
  }
  async function createFromSlots(name: string, slots: typeof draftSlots) {
    setLibraryBusy(true);
    setError('');
    try {
      const created = await callTool<PromptStack>(
        'create_prompt_stack',
        { name, slots: slots.map(toWireSlot) },
        apiKey,
      );
      await load(created.stackId);
      setMobileShowEditor(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to create prompt stack');
    } finally {
      setLibraryBusy(false);
    }
  }
  function nextName(base: string): string {
    return uniqueStackName(base, (stacks ?? []).map((stack) => stack.name));
  }
  async function handleCreate() {
    if (!(await confirmDiscard())) return;
    const name = await promptDialog({
      title: 'New prompt stack',
      label: 'Name',
      placeholder: 'e.g. School morning',
    });
    if (!name) return;
    await createFromSlots(nextName(name), starterSlots());
  }
  async function handleClone() {
    if (!selected) return;
    await createFromSlots(nextName(`${selected.name} copy`), draftSlots);
  }
  async function handleDelete() {
    if (!selected || selected.isBuiltin) return;
    const unsaved = dirty ? ' Unsaved changes to this stack are lost too.' : '';
    const confirmed = await confirmDialog({
      title: `Delete “${selected.name}”?`,
      body: `Chats using it fall back to the default context assembly.${unsaved}`,
      danger: true,
    });
    if (!confirmed) return;
    setLibraryBusy(true);
    try {
      await callTool('delete_prompt_stack', { stackId: selected.stackId }, apiKey);
      setMobileShowEditor(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete prompt stack');
    } finally {
      setLibraryBusy(false);
    }
  }
  async function handleSetDefault() {
    if (!selected) return;
    setLibraryBusy(true);
    try {
      await callTool('set_default_prompt_stack', { stackId: selected.isDefault ? null : selected.stackId }, apiKey);
      setStacks(
        (current) =>
          current?.map((stack) => ({
            ...stack,
            isDefault: !selected.isDefault && stack.stackId === selected.stackId,
          })) ?? current,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update default');
    } finally {
      setLibraryBusy(false);
    }
  }
  async function copyAnalysis() {
    try {
      await navigator.clipboard.writeText(stackAnalysisText(draftName, draftSlots));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      showToast({
        tone: 'danger',
        message: 'Could not copy the analysis',
        detail: 'The browser blocked clipboard access.',
      });
    }
  }
  if (stacks === null) return <div className="promptstacks-view loading">Loading prompt stacks…</div>;
  return (
    <div className={`promptstacks-view${mobileShowEditor ? ' mobile-editor' : ''}`}>
      <PromptStackListPane
        stacks={stacks}
        selectedId={selectedId}
        busy={busy}
        onSelect={(id) => void selectStack(id)}
        onCreate={() => void handleCreate()}
      />
      <PromptStackEditorPane
        selected={selected}
        error={error}
        readOnly={readOnly}
        busy={busy}
        dirty={dirty}
        saved={saved}
        copied={copied}
        draftName={draftName}
        draftSlots={draftSlots}
        groupRuns={groupRuns}
        expanded={expanded}
        onBack={() => setMobileShowEditor(false)}
        onNameChange={setName}
        onSave={() => void save()}
        onDiscard={discard}
        onDelete={() => void handleDelete()}
        onClone={() => void handleClone()}
        onCopyAnalysis={() => void copyAnalysis()}
        onSetDefault={() => void handleSetDefault()}
        onToggleExpanded={(index) => setExpanded(expanded === index ? null : index)}
        onUpdateSlot={updateSlot}
        onMoveSlot={moveSlot}
        onRemoveSlot={(index) => {
          mutate(draftSlots.filter((_, i) => i !== index));
          setExpanded(null);
        }}
        onToggleGroup={(index) => mutate(toggleSlotGroup(draftSlots, index))}
        onGroupNameChange={(index, name) => mutate(setSlotGroupName(draftSlots, index, name))}
        onAddMarker={(key) => {
          mutate([...draftSlots, markerSlot(key)]);
          setExpanded(draftSlots.length);
        }}
        onAddCustom={() => {
          mutate([...draftSlots, customSlot()]);
          setExpanded(draftSlots.length);
        }}
      />
    </div>
  );
}
