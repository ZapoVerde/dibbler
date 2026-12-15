/**
 * @file frontend/src/components/settings/connections/VisionConnectionEditor.tsx
 * @stamp 2026-11-30
 * @architectural-role Stateful Owner — one named vision-reader draft
 * @description
 * Create/edit/activate/delete one vision connection. The row is name + kind + model; every kind
 * authenticates through a shared shared credential — `opencode_go_api_key` for both OpenCode
 * kinds, `gemini_api_key` for Google, `openrouter_api_key` for OpenRouter — so there is no key field
 * here, only a warning when that credential is missing.
 *
 * The two OpenCode rows are labelled by what pays for them, because that is the only difference:
 * the Go subscription does not serve Gemini 4 Neon (the gateway rejects it by name) while the
 * pay-as-you-go Console endpoint does. Choosing the row is choosing the endpoint. Switching model is
 * simply editing the Model field; the Vision page resolves the active/selected row per read.
 *
 * @api-declaration VisionConnectionEditor — props: selected, isNew, adminKey, onSaved, onDeleted,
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
  adminActivateVisionConnection,
  adminCreateVisionConnection,
  adminDeleteVisionConnection,
  adminUpdateVisionConnection,
} from '../../../api/client';
import type { VisionConnectionKind, VisionConnectionSummary } from '../../../api/types';
import { Button, Input, Select, StatusText, confirmDialog } from '../../../ui';

interface Props {
  selected: VisionConnectionSummary | null;
  isNew: boolean;
  adminKey: string | null;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  onCancel: () => void;
}

interface Draft {
  name: string;
  kind: VisionConnectionKind;
  model: string;
}

const KINDS: { id: VisionConnectionKind; label: string }[] = [
  { id: 'opencode', label: 'OpenCode Console — pay as you go (Gemini 4 Neon)' },
  { id: 'opencode-go', label: 'OpenCode Go — subscription' },
  { id: 'gemini', label: 'Google Gemini (shared key)' },
  { id: 'openrouter', label: 'OpenRouter (shared key)' },
];

const DEFAULT_MODELS: Record<VisionConnectionKind, string> = {
  opencode: 'gemini-4-neon',
  'opencode-go': 'gemini-4-argon',
  gemini: 'gemini-4-neon',
  openrouter: 'google/gemini-4-neon',
};

const CREDENTIALS: Record<VisionConnectionKind, string> = {
  opencode: 'opencode_go_api_key',
  'opencode-go': 'opencode_go_api_key',
  gemini: 'gemini_api_key',
  openrouter: 'openrouter_api_key',
};

function emptyDraft(): Draft {
  // Neon on the pay-as-you-go endpoint is the default because it is the reader this family exists
  // to make configurable: it is a vision model, it is not on the Go subscription, and a fresh row
  // should not start at something the chosen kind cannot serve.
  return { name: '', kind: 'opencode', model: DEFAULT_MODELS.opencode };
}

function fromConnection(connection: VisionConnectionSummary): Draft {
  return { name: connection.name, kind: connection.kind, model: connection.model };
}

export default function VisionConnectionEditor({ selected, isNew, adminKey, onSaved, onDeleted, onCancel }: Props) {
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
      if (!isNew && !selected) throw new Error('choose a vision connection or start a new one');
      const saved = isNew
        ? await adminCreateVisionConnection(body(), adminKey)
        : await adminUpdateVisionConnection(selected!.id, body(), adminKey);
      onSaved(saved.id);
      setStatus('Saved. The reader is resolved per read — no restart needed.');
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
      await adminActivateVisionConnection(selected.id, adminKey);
      onSaved(selected.id);
      setStatus('Default reader. The Vision page now reads through this row.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to activate');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected) return;
    const ok = await confirmDialog({
      title: `Delete the vision connection “${selected.name}”?`,
      body: 'The Vision page will read nothing until another row is activated or selected.',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await adminDeleteVisionConnection(selected.id, adminKey);
      onDeleted();
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to delete');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connection-editor">
      <h3>{isNew ? 'New vision connection' : selected?.name ?? 'Vision connection'}</h3>
      <label>Name<Input value={draft.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Provider
        <Select value={draft.kind} onChange={(e) => {
          const kind = e.target.value as VisionConnectionKind;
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
        Uses the shared <code>{CREDENTIALS[draft.kind]}</code> credential
        (Settings → Credentials). {draft.kind === 'opencode-go'
          ? 'Go serves a fixed model list; Gemini 4 Neon is not included — use the pay-as-you-go row for it.'
          : 'The model list comes from this endpoint, and the Vision page offers whatever it serves.'}
      </p>
      {selected && !selected.hasApiKey && (
        <p className="error-banner">{CREDENTIALS[selected.kind]} is not configured — set it in Settings → Credentials.</p>
      )}
      <div className="settings-row">
        <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {isNew && <Button variant="quiet" onClick={onCancel} disabled={busy}>Cancel</Button>}
        {!isNew && selected && !selected.isActive && <Button variant="quiet" onClick={activate} disabled={busy}>Set as default</Button>}
        {!isNew && <Button variant="quiet" onClick={remove} disabled={busy}>Delete</Button>}
      </div>
      {status && <StatusText>{status}</StatusText>}
    </div>
  );
}
