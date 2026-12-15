/**
 * @file frontend/src/components/settings/connections/TextConnectionEditor.tsx
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — one named text connection draft
 * @description
 * Create/edit/test/activate/delete one DB-backed text connection. Model is free text with a
 * loaded catalog as suggestions: a provider can serve a model its /models endpoint omits, and the
 * saved value must never be silently replaced. The API key field is write-only — it is blank for a
 * saved connection and only sent when the operator types a new one.
 *
 * New drafts can browse the provider catalog before the first Save: shared-credential kinds
 * (OpenCode Go et al.) resolve their stored key server-side, while a per-row kind sends the base
 * URL and key that are currently in the form. That removes the old chicken-and-egg where a model
 * id had to be guessed before the catalog button even appeared.
 *
 * The form is split into presentation components under connections/text/ (fields, model picker,
 * options, action bar); the draft, catalog and statuses live here. Draft shape, provider metadata
 * and request payloads live in textConnectionFormat.ts, so the payload rules are stated once.
 *
 * @api-declaration TextConnectionEditor — props: selected, isNew, adminKey, onSaved, onDeleted,
 *   onCancel.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [draft, catalog, save/test status]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminActivateConnection,
  adminCreateConnection,
  adminDeleteConnection,
  adminListConnectionModels,
  adminListDraftConnectionModels,
  adminSetChatFallback,
  adminTestConnection,
  adminUpdateConnection,
} from '../../../api/client';
import type { ConnectionTestResult, LlmConnectionKind, LlmConnectionSummary, ProfileModelsResult } from '../../../api/types';
import { confirmDialog } from '../../../ui';
import { TextConnectionActions } from './text/TextConnectionActions';
import { TextConnectionFields } from './text/TextConnectionFields';
import { TextConnectionOptions } from './text/TextConnectionOptions';
import { TextModelPicker } from './text/TextModelPicker';
import {
  createConnectionPayload,
  draftCatalogRequest,
  emptyDraft,
  filterModels,
  fromConnection,
  hasCatalog,
  kindMeta,
  matchesSavedConnection,
  needsOwnKey,
  updateConnectionPayload,
  type Draft,
} from './text/textConnectionFormat';

interface Props {
  selected: LlmConnectionSummary | null;
  isNew: boolean;
  adminKey: string | null;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onCancel: () => void;
}

export default function TextConnectionEditor({ selected, isNew, adminKey, onSaved, onDeleted, onCancel }: Props) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [catalog, setCatalog] = useState<ProfileModelsResult | null>(null);
  const [catalogStatus, setCatalogStatus] = useState('');
  const [status, setStatus] = useState('');
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState('');

  useEffect(() => {
    setDraft(selected ? fromConnection(selected) : emptyDraft());
    setStatus('');
    setTest(null);
    setCatalog(null);
    setCatalogStatus('');
    setModelOpen(false);
    setModelFilter('');
  }, [selected?.id, selected?.updatedAt]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function resetCatalog() {
    setCatalog(null);
    setCatalogStatus('');
    setModelOpen(false);
    setModelFilter('');
  }

  function chooseKind(kind: LlmConnectionKind) {
    setDraft((current) => ({
      ...current,
      kind,
      name: current.name.trim() ? current.name : kindMeta(kind).name,
    }));
    // The previous kind's catalog is not evidence about this one.
    resetCatalog();
  }

  async function loadModels() {
    if (!hasCatalog(draft.kind)) {
      setCatalogStatus('Anthropic does not expose a model catalog here — type the model id.');
      return;
    }
    setCatalogBusy(true);
    setCatalogStatus('Loading models…');
    try {
      // Use the saved row only while the form still describes it exactly. A changed provider,
      // endpoint, or newly typed key must be previewed as a draft, or the list would describe a
      // connection the operator is no longer looking at.
      const result = selected && matchesSavedConnection(draft, selected, isNew)
        ? await adminListConnectionModels(selected.id, adminKey)
        : await adminListDraftConnectionModels(draftCatalogRequest(draft), adminKey);

      setCatalog(result);
      if (result.models.length === 0) {
        setCatalogStatus('The provider returned no models. You can still type an id.');
        setModelOpen(false);
      } else {
        setCatalogStatus(
          `${result.models.length} model${result.models.length === 1 ? '' : 's'} loaded. Start typing in Model to filter.`,
        );
        setModelFilter('');
        setModelOpen(true);
        // Preserve anything already typed, but remove the blank-field friction on a fresh draft.
        if (!draft.model.trim()) {
          const first = result.defaultModel || result.models[0]!.id;
          setDraft((current) => (current.model.trim() ? current : { ...current, model: first }));
        }
      }
    } catch (err) {
      setCatalog(null);
      setCatalogStatus(err instanceof ApiError ? err.message : 'failed to load models');
    } finally {
      setCatalogBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setStatus('');
    try {
      if (!draft.name.trim() || !draft.model.trim()) throw new Error('name and model are required');
      if (isNew) {
        if (needsOwnKey(draft.kind) && !draft.apiKey) throw new Error('this kind needs its own API key');
        const created = await adminCreateConnection(createConnectionPayload(draft), adminKey);
        onSaved(created.id);
      } else if (selected) {
        const updated = await adminUpdateConnection(selected.id, updateConnectionPayload(draft), adminKey);
        onSaved(updated.id);
      } else {
        throw new Error('choose a connection or start a new one');
      }
      setDraft((current) => ({ ...current, apiKey: '' }));
      setStatus('Saved.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to save');
    } finally {
      setBusy(false);
    }
  }

  async function activate() {
    if (!selected) return;
    setBusy(true);
    try {
      await adminActivateConnection(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Active — the next turn uses this connection.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to activate');
    } finally {
      setBusy(false);
    }
  }

  async function setFallback() {
    if (!selected) return;
    setBusy(true);
    try {
      await adminSetChatFallback(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Set as chat fallback.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to set fallback');
    } finally {
      setBusy(false);
    }
  }

  async function clearFallback() {
    if (!selected) return;
    setBusy(true);
    try {
      await adminSetChatFallback(null, adminKey);
      onSaved(selected.id);
      setStatus('Chat fallback cleared.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to clear fallback');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected) return;
    const ok = await confirmDialog({
      title: `Delete the connection “${selected.name}”?`,
      body: 'Chats pinned to it fall back to the deployment default.',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminDeleteConnection(selected.id, adminKey);
      onDeleted();
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to delete');
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    if (!selected) return;
    setBusy(true);
    setTest(null);
    try {
      setTest(await adminTestConnection(selected.id, adminKey));
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to test');
    } finally {
      setBusy(false);
    }
  }

  const providerCredentialMissing = selected && selected.usesProviderCredential && !selected.providerCredentialConfigured;
  const filteredModels = filterModels(catalog, modelFilter);
  const visibleModels = filteredModels.slice(0, 50);

  return (
    <div className="connection-editor">
      <h3>{isNew ? 'New text connection' : selected?.name ?? 'Text connection'}</h3>
      <TextConnectionFields
        draft={draft}
        isNew={isNew}
        update={update}
        chooseKind={chooseKind}
        resetCatalog={resetCatalog}
        providerCredentialMissing={Boolean(providerCredentialMissing)}
      />
      <TextModelPicker
        draft={draft}
        update={update}
        catalog={catalog}
        catalogStatus={catalogStatus}
        modelOpen={modelOpen}
        setModelOpen={setModelOpen}
        modelFilter={modelFilter}
        setModelFilter={setModelFilter}
        filteredModels={filteredModels}
        visibleModels={visibleModels}
        busy={busy}
        catalogBusy={catalogBusy}
        loadModels={loadModels}
        hasCatalog={hasCatalog(draft.kind)}
      />
      <TextConnectionOptions draft={draft} update={update} />
      <TextConnectionActions
        draft={draft}
        busy={busy}
        isNew={isNew}
        selected={selected}
        save={save}
        onCancel={onCancel}
        runTest={runTest}
        activate={activate}
        setFallback={setFallback}
        clearFallback={clearFallback}
        remove={remove}
        status={status}
        test={test}
      />
    </div>
  );
}
