/**
 * @file frontend/src/components/settings/connections/GroundingConnectionEditor.tsx
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — one named grounding connection draft
 * @description
 * Create/edit/activate/delete one grounding connection. The row is name + kind + model; its key is
 * the shared shared credential for that kind (gemini_api_key or exa_api_key), so there is no write-only
 * key field here — the panel only warns when that credential is not configured. Switching model
 * (Flash → Argon, or Flash-Lite for cost) is simply editing the Model field: it is a column, not
 * code, and the plugin resolves the active row per research call.
 *
 * @api-declaration GroundingConnectionEditor — props: selected, isNew, adminKey, onSaved,
 *   onDeleted, onCancel.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [draft, save status]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminActivateGroundingConnection,
  adminCreateGroundingConnection,
  adminDeleteGroundingConnection,
  adminSetGroundingFallback,
  adminUpdateGroundingConnection,
} from '../../../api/client';
import type { GroundingConnectionKind, GroundingConnectionSummary } from '../../../api/types';
import { Button, Input, Select, StatusText, confirmDialog } from '../../../ui';

interface Props {
  selected: GroundingConnectionSummary | null;
  isNew: boolean;
  adminKey: string | null;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onCancel: () => void;
}

interface Draft {
  name: string;
  kind: GroundingConnectionKind;
  model: string;
}

const KINDS: { id: GroundingConnectionKind; label: string }[] = [
  { id: 'gemini-grounding', label: 'Gemini + Google Search' },
  { id: 'exa', label: 'Exa (answer + citations)' },
];

const DEFAULT_MODELS: Record<GroundingConnectionKind, string> = {
  'gemini-grounding': 'gemini-3.8-flash',
  exa: 'exa',
};

function emptyDraft(): Draft {
  return { name: '', kind: 'gemini-grounding', model: DEFAULT_MODELS['gemini-grounding'] };
}

function fromConnection(connection: GroundingConnectionSummary): Draft {
  return { name: connection.name, kind: connection.kind, model: connection.model };
}

export default function GroundingConnectionEditor({ selected, isNew, adminKey, onSaved, onDeleted, onCancel }: Props) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(selected ? fromConnection(selected) : emptyDraft());
    setStatus('');
  }, [selected?.id, selected?.updatedAt]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function body(): Record<string, unknown> {
    return { name: draft.name.trim(), kind: draft.kind, model: draft.model.trim() };
  }

  async function save() {
    setBusy(true);
    setStatus('');
    try {
      if (!draft.name.trim() || !draft.model.trim()) throw new Error('name and model are required');
      if (!isNew && !selected) throw new Error('choose a grounding connection or start a new one');
      const saved = isNew
        ? await adminCreateGroundingConnection(body(), adminKey)
        : await adminUpdateGroundingConnection(selected!.id, body(), adminKey);
      onSaved(saved.id);
      setStatus('Saved. The active row is read per research call — no restart needed.');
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
      await adminActivateGroundingConnection(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Active for deep_research.');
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
      await adminSetGroundingFallback(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Set as grounding fallback.');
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
      await adminSetGroundingFallback(null, adminKey);
      onSaved(selected.id);
      setStatus('Grounding fallback cleared.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to clear fallback');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected) return;
    const ok = await confirmDialog({
      title: `Delete the grounding connection “${selected.name}”?`,
      body: 'deep_research will have no active connection until you activate another.',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminDeleteGroundingConnection(selected.id, adminKey);
      onDeleted();
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to delete');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connection-editor">
      <h3>{isNew ? 'New grounding connection' : selected?.name ?? 'Grounding connection'}</h3>
      <label>Name<Input value={draft.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Provider
        <Select value={draft.kind} onChange={(e) => {
          const kind = e.target.value as GroundingConnectionKind;
          update('kind', kind);
          update('model', DEFAULT_MODELS[kind]);
        }}>
          {KINDS.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
        </Select>
      </label>
      <label>Model
        <Input
          value={draft.model}
          onChange={(e) => update('model', e.target.value)}
          placeholder={DEFAULT_MODELS[draft.kind]}
        />
      </label>
      <p className="status">
        Uses the shared <code>{draft.kind === 'exa' ? 'exa_api_key' : 'gemini_api_key'}</code> credential
        (Settings → Credentials). Switching provider or model is just these fields.
      </p>
      {selected && !selected.hasApiKey && (
        <p className="error-banner">{selected.kind === 'exa' ? 'exa_api_key' : 'gemini_api_key'} is not configured — set it in Settings → Credentials.</p>
      )}
      <div className="settings-row">
        <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {isNew && <Button variant="quiet" onClick={onCancel} disabled={busy}>Cancel</Button>}
        {!isNew && selected && !selected.isActive && <Button variant="quiet" onClick={activate} disabled={busy}>Set as default</Button>}
        {!isNew && selected && !selected.isActive && !selected.isFallback && (
          <Button variant="quiet" onClick={setFallback} disabled={busy}>Set as fallback</Button>
        )}
        {!isNew && selected?.isFallback && (
          <Button variant="quiet" onClick={clearFallback} disabled={busy}>Clear fallback</Button>
        )}
        {!isNew && <Button variant="quiet" onClick={remove} disabled={busy}>Delete</Button>}
      </div>
      {status && <StatusText>{status}</StatusText>}
    </div>
  );
}
