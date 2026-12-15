/**
 * @file frontend/src/components/settings/connections/DecisionModelEditor.tsx
 * @stamp 2026-11-01
 * @architectural-role Stateful Owner — one Decision Model draft
 * @description
 * Create/edit/test/delete one Decision Model. The native OpenRouter Decisions transport keeps its
 * own known model; an llm-connection model points at a named text connection and may leave the
 * model blank to inherit that connection's model. A test is a real paid call.
 *
 * @api-declaration DecisionModelEditor — props: connections, selected, isNew, adminKey, onSaved,
 *   onDeleted, onCancel.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [draft, test result, save status]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminCreateDecisionModel,
  adminDeleteDecisionModel,
  adminSetDecisionSettings,
  adminTestDecisionModel,
  adminUpdateDecisionModel,
} from '../../../api/client';
import type { DecisionModelProviderKind, DecisionModelSummary, LlmConnectionSummary } from '../../../api/types';
import { Button, Input, Select, StatusText, confirmDialog } from '../../../ui';

interface Props {
  connections: LlmConnectionSummary[];
  selected: DecisionModelSummary | null;
  isNew: boolean;
  adminKey: string | null;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onCancel: () => void;
}

interface Draft {
  name: string;
  provider: DecisionModelProviderKind;
  connectionId: string;
  model: string;
}

const NATIVE_MODEL = 'openai/gpt-6-luna-decisions';

function emptyDraft(connections: LlmConnectionSummary[]): Draft {
  return { name: '', provider: 'openrouter-decisions', connectionId: connections[0]?.id ?? '', model: NATIVE_MODEL };
}

function fromModel(model: DecisionModelSummary): Draft {
  return {
    name: model.name,
    provider: model.provider,
    connectionId: model.connectionId ?? '',
    model: model.model,
  };
}

export default function DecisionModelEditor({ connections, selected, isNew, adminKey, onSaved, onDeleted, onCancel }: Props) {
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(connections));
  const [status, setStatus] = useState('');
  const [test, setTest] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(selected ? fromModel(selected) : emptyDraft(connections));
    setStatus('');
    setTest(null);
  }, [selected?.id, selected?.updatedAt, connections]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function chooseProvider(provider: DecisionModelProviderKind) {
    setDraft((current) => ({
      ...current,
      provider,
      model: provider === 'openrouter-decisions' ? NATIVE_MODEL : '',
      connectionId: provider === 'llm-connection' ? current.connectionId || connections[0]?.id || '' : '',
    }));
  }

  async function save() {
    setBusy(true);
    setStatus('');
    try {
      if (!draft.name.trim()) throw new Error('name is required');
      if (draft.provider === 'llm-connection' && !draft.connectionId) throw new Error('select a connection');
      if (!isNew && !selected) throw new Error('choose a Decision Model or start a new one');
      const body = {
        name: draft.name.trim(),
        provider: draft.provider,
        model: draft.model.trim(),
        ...(draft.provider === 'llm-connection' ? { connectionId: draft.connectionId } : {}),
      };
      const saved = isNew
        ? await adminCreateDecisionModel(body, adminKey)
        : await adminUpdateDecisionModel(selected!.id, body, adminKey);
      onSaved(saved.id);
      setStatus('Saved.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to save');
    } finally {
      setBusy(false);
    }
  }

  async function setDefault() {
    if (!selected) return;
    setBusy(true);
    try {
      await adminSetDecisionSettings(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Set as the deployment default.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to set default');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected) return;
    const ok = await confirmDialog({
      title: `Delete the Decision Model “${selected.name}”?`,
      body: 'Chats using it fall back to the deployment default.',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminDeleteDecisionModel(selected.id, adminKey);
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
      const result = await adminTestDecisionModel(selected.id, adminKey);
      setTest({ ok: result.ok, latencyMs: result.latencyMs, ...(result.error ? { error: result.error } : {}) });
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to test');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connection-editor">
      <h3>{isNew ? 'New Decision Model' : selected?.name ?? 'Decision Model'}</h3>
      <label>Name<Input value={draft.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Provider
        <Select value={draft.provider} onChange={(e) => chooseProvider(e.target.value as DecisionModelProviderKind)}>
          <option value="openrouter-decisions">OpenRouter Decisions (native)</option>
          <option value="llm-connection">Named text connection</option>
        </Select>
      </label>
      {draft.provider === 'llm-connection' ? (
        <label>Connection
          <Select value={draft.connectionId} onChange={(e) => update('connectionId', e.target.value)}>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>{connection.name} — {connection.model}</option>
            ))}
          </Select>
        </label>
      ) : null}
      <label>
        Model {draft.provider === 'llm-connection' ? '(blank inherits the connection model)' : ''}
        <Input value={draft.model} onChange={(e) => update('model', e.target.value)} placeholder={draft.provider === 'llm-connection' ? 'inherit' : NATIVE_MODEL} />
      </label>
      <div className="settings-row">
        <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {isNew && <Button variant="quiet" onClick={onCancel} disabled={busy}>Cancel</Button>}
        {!isNew && <Button variant="quiet" onClick={runTest} disabled={busy}>Test</Button>}
        {!isNew && selected && !selected.isDefault && (
          <Button variant="quiet" onClick={setDefault} disabled={busy}>Set as default</Button>
        )}
        {!isNew && <Button variant="quiet" onClick={remove} disabled={busy}>Delete</Button>}
      </div>
      {status && <StatusText>{status}</StatusText>}
      {test && (
        <StatusText>
          {test.ok ? `Test passed in ${test.latencyMs}ms` : `Test failed in ${test.latencyMs}ms: ${test.error}`}
        </StatusText>
      )}
    </div>
  );
}
