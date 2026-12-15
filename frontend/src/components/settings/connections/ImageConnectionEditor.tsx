/**
 * @file frontend/src/components/settings/connections/ImageConnectionEditor.tsx
 * @stamp 2026-11-01
 * @architectural-role Stateful Owner — one named image-generation connection draft
 * @description
 * Create/edit/activate/delete one image connection. A purpose scopes the single active row, so the
 * Activate action below says which default it is setting. Keys are write-only: the field is blank
 * for a saved row and only sent when the operator types a new value.
 *
 * @api-declaration ImageConnectionEditor — props: selected, isNew, adminKey, onSaved, onDeleted,
 *   onCancel.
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
  adminActivateImageConnection,
  adminCreateImageConnection,
  adminDeleteImageConnection,
  adminUpdateImageConnection,
} from '../../../api/client';
import type { ImageConnectionKind, ImageConnectionPurpose, ImageConnectionSummary } from '../../../api/types';
import { Button, Input, Select, StatusText, confirmDialog } from '../../../ui';

interface Props {
  selected: ImageConnectionSummary | null;
  isNew: boolean;
  adminKey: string | null;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onCancel: () => void;
}

interface Draft {
  name: string;
  kind: ImageConnectionKind;
  model: string;
  baseUrl: string;
  apiKey: string;
  purpose: ImageConnectionPurpose;
  width: string;
  height: string;
  samplingSteps: string;
  cfgScale: string;
  samplerName: string;
}

const KINDS: { id: ImageConnectionKind; label: string }[] = [
  { id: 'runware', label: 'Runware' },
  { id: 'fal-ai', label: 'fal.ai' },
  { id: 'pollinations', label: 'Pollinations' },
  { id: 'openai-images', label: 'OpenAI Images' },
  { id: 'comfyui', label: 'ComfyUI (self-hosted)' },
];

const KEYLESS = new Set<ImageConnectionKind>(['comfyui']);

function emptyDraft(): Draft {
  return {
    name: '',
    kind: 'runware',
    model: '',
    baseUrl: '',
    apiKey: '',
    purpose: 'background',
    width: '1344',
    height: '768',
    samplingSteps: '30',
    cfgScale: '7',
    samplerName: '',
  };
}

function fromConnection(connection: ImageConnectionSummary): Draft {
  return {
    name: connection.name,
    kind: connection.kind,
    model: connection.model,
    baseUrl: connection.baseUrl ?? '',
    apiKey: '',
    purpose: connection.purpose,
    width: String(connection.width),
    height: String(connection.height),
    samplingSteps: String(connection.samplingSteps),
    cfgScale: String(connection.cfgScale),
    samplerName: connection.samplerName ?? '',
  };
}

export default function ImageConnectionEditor({ selected, isNew, adminKey, onSaved, onDeleted, onCancel }: Props) {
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
    return {
      name: draft.name.trim(),
      kind: draft.kind,
      model: draft.model.trim(),
      ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
      ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
      purpose: draft.purpose,
      width: Number(draft.width),
      height: Number(draft.height),
      samplingSteps: Number(draft.samplingSteps),
      cfgScale: Number(draft.cfgScale),
      ...(draft.samplerName.trim() ? { samplerName: draft.samplerName.trim() } : {}),
    };
  }

  async function save() {
    setBusy(true);
    setStatus('');
    try {
      if (!draft.name.trim() || !draft.model.trim()) throw new Error('name and model are required');
      if (isNew && !KEYLESS.has(draft.kind) && !draft.apiKey) throw new Error('this provider needs an API key');
      if (!isNew && !selected) throw new Error('choose an image connection or start a new one');
      const saved = isNew
        ? await adminCreateImageConnection(body(), adminKey)
        : await adminUpdateImageConnection(selected!.id, body(), adminKey);
      onSaved(saved.id);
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
      await adminActivateImageConnection(selected.id, adminKey);
      onSaved(selected.id);
      setStatus(`Active for ${selected.purpose}.`);
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to activate');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected) return;
    const ok = await confirmDialog({
      title: `Delete the image connection “${selected.name}”?`,
      body: 'Anything using it falls back to the deployment default.',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminDeleteImageConnection(selected.id, adminKey);
      onDeleted();
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to delete');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connection-editor">
      <h3>{isNew ? 'New image connection' : selected?.name ?? 'Image connection'}</h3>
      <label>Name<Input value={draft.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Provider
        <Select value={draft.kind} onChange={(e) => update('kind', e.target.value as ImageConnectionKind)}>
          {KINDS.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
        </Select>
      </label>
      <label>Model<Input value={draft.model} onChange={(e) => update('model', e.target.value)} /></label>
      <label>Purpose
        <Select value={draft.purpose} onChange={(e) => update('purpose', e.target.value as ImageConnectionPurpose)}>
          <option value="background">Background</option>
          <option value="portrait">Portrait</option>
          <option value="bgrm">Background removal</option>
        </Select>
      </label>
      {draft.kind !== 'runware' || draft.baseUrl ? (
        <label>Base URL<Input value={draft.baseUrl} onChange={(e) => update('baseUrl', e.target.value)} placeholder={draft.kind === 'comfyui' ? 'http://comfyui:8188' : 'optional override'} /></label>
      ) : null}
      {!KEYLESS.has(draft.kind) && (
        <label>
          {isNew ? 'API key' : 'New API key (leave blank to keep the stored one)'}
          <Input type="password" value={draft.apiKey} onChange={(e) => update('apiKey', e.target.value)} />
        </label>
      )}
      <div className="settings-row">
        <label>Width<Input type="number" value={draft.width} onChange={(e) => update('width', e.target.value)} /></label>
        <label>Height<Input type="number" value={draft.height} onChange={(e) => update('height', e.target.value)} /></label>
      </div>
      <div className="settings-row">
        <label>Steps<Input type="number" value={draft.samplingSteps} onChange={(e) => update('samplingSteps', e.target.value)} /></label>
        <label>CFG<Input type="number" step="0.1" value={draft.cfgScale} onChange={(e) => update('cfgScale', e.target.value)} /></label>
      </div>
      <label>Sampler<Input value={draft.samplerName} onChange={(e) => update('samplerName', e.target.value)} placeholder="provider default" /></label>
      <div className="settings-row">
        <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {isNew && <Button variant="quiet" onClick={onCancel} disabled={busy}>Cancel</Button>}
        {!isNew && selected && !selected.isActive && <Button variant="quiet" onClick={activate} disabled={busy}>Set as {selected.purpose} default</Button>}
        {!isNew && <Button variant="quiet" onClick={remove} disabled={busy}>Delete</Button>}
      </div>
      {status && <StatusText>{status}</StatusText>}
    </div>
  );
}
