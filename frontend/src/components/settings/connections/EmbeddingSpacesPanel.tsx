/**
 * @file frontend/src/components/settings/connections/EmbeddingSpacesPanel.tsx
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — embedding spaces, their coverage, and the transfer switch
 * @description
 * The Connections → Embeddings surface. Two deliberate shapes are visible here:
 *
 *   1. Activate plans a transfer and shows its estimate; it never says "search switched". The
 *      active badge is separate from the transfer card, because until the runner completes the
 *      pointer has not moved.
 *   2. Stop and Resume are the same work with different counters. There is no "restart from zero"
 *      button because the backend never re-embeds a row that already has the target vector — the
 *      UI should not suggest otherwise.
 *
 * Polling only runs while a transfer is pending/running/paused. A completed or failed transfer is
 * fetched once with the list and does not keep a tab awake.
 *
 * @api-declaration EmbeddingSpacesPanel — props: adminKey.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [space list, transfer list, new-space draft, poll timer, status text]
 *     external_io:     [HTTP]
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  adminActivateEmbeddingSpace,
  adminCreateEmbeddingSpace,
  adminDeleteEmbeddingSpace,
  adminListEmbeddingSpaces,
  adminCancelEmbeddingTransfer,
  adminPauseEmbeddingTransfer,
  adminStartEmbeddingTransfer,
} from '../../../api/client';
import type {
  EmbeddingProviderKind,
  EmbeddingSpaceSummary,
  EmbeddingTransferSummary,
} from '../../../api/types';
import { Button, EmptyState, Input, Select, StatusText, confirmDialog } from '../../../ui';

interface Props {
  adminKey: string | null;
}

interface Draft {
  name: string;
  provider: EmbeddingProviderKind;
  model: string;
  dimension: string;
}

const PROVIDERS: { id: EmbeddingProviderKind; label: string; defaultModel: string; defaultDimension: string }[] = [
  { id: 'voyage', label: 'Voyage AI', defaultModel: 'voyage-4', defaultDimension: '2048' },
  { id: 'openai', label: 'OpenAI', defaultModel: 'text-embedding-3-small', defaultDimension: '1536' },
];

const OPEN_STATUSES = new Set(['pending', 'running', 'paused', 'failed']);
// Poll only while work is actually moving. A pending plan waits for a click; a paused or failed one
// waits for a decision. Neither changes on its own.

function emptyDraft(): Draft {
  return { name: '', provider: 'voyage', model: 'voyage-4', dimension: '2048' };
}

function count(n: number): string {
  return n.toLocaleString();
}

export default function EmbeddingSpacesPanel({ adminKey }: Props) {
  const [spaces, setSpaces] = useState<EmbeddingSpaceSummary[] | null>(null);
  const [transfers, setTransfers] = useState<EmbeddingTransferSummary[]>([]);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await adminListEmbeddingSpaces(adminKey);
      setSpaces(result.spaces);
      setTransfers(result.transfers);
      setStatus('');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'failed to load embedding spaces');
    }
  }, [adminKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const openTransfer = transfers.find((transfer) => OPEN_STATUSES.has(transfer.status)) ?? null;

  // Poll only while something is actually moving (or waiting to be started). A stopped tab should
  // not spend an admin request every two seconds forever.
  useEffect(() => {
    if (timer.current !== null) {
      window.clearInterval(timer.current);
      timer.current = null;
    }
    if (!openTransfer || openTransfer.status !== 'running') return;
    timer.current = window.setInterval(() => void load(), 2000);
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
      timer.current = null;
    };
  }, [openTransfer?.transferId, openTransfer?.status, load]);

  function updateDraft<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function chooseProvider(provider: EmbeddingProviderKind) {
    const config = PROVIDERS.find((candidate) => candidate.id === provider)!;
    setDraft((current) => ({
      ...current,
      provider,
      model: config.defaultModel,
      dimension: config.defaultDimension,
    }));
  }

  async function create() {
    setBusy(true);
    setStatus('');
    try {
      const dimension = Number(draft.dimension);
      if (!draft.name.trim() || !draft.model.trim()) throw new Error('name, provider and model are required');
      if (!Number.isInteger(dimension) || dimension <= 0) throw new Error('dimension must be a positive integer');
      await adminCreateEmbeddingSpace(
        { name: draft.name.trim(), provider: draft.provider, model: draft.model.trim(), dimension },
        adminKey,
      );
      setDraft(emptyDraft());
      await load();
      setStatus('Space created. Activate it to plan a transfer.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to create the space');
    } finally {
      setBusy(false);
    }
  }

  async function activate(space: EmbeddingSpaceSummary) {
    setBusy(true);
    setStatus('');
    try {
      const transfer = await adminActivateEmbeddingSpace(space.id, adminKey);
      await load();
      setStatus(
        `${transfer.missingRows === 0 ? 'Everything is already embedded.' : 'Transfer planned.'} ` +
          `${count(transfer.missingRows)} row(s) still lack this space, about ${count(transfer.estimatedTokens)} tokens. ` +
          'Search has not switched — press Start transfer to run it.',
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to plan the transfer');
    } finally {
      setBusy(false);
    }
  }

  async function start(transfer: EmbeddingTransferSummary) {
    setBusy(true);
    setStatus('');
    try {
      await adminStartEmbeddingTransfer(transfer.transferId, adminKey);
      await load();
      setStatus(transfer.status === 'paused' || transfer.status === 'failed' ? 'Transfer resumed.' : 'Transfer started.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to start the transfer');
    } finally {
      setBusy(false);
    }
  }

  async function pause(transfer: EmbeddingTransferSummary) {
    setBusy(true);
    setStatus('');
    try {
      await adminPauseEmbeddingTransfer(transfer.transferId, adminKey);
      await load();
      setStatus('Transfer paused. Completed rows are kept; resume never re-embeds them.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to pause the transfer');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(transfer: EmbeddingTransferSummary) {
    if (!(await confirmDialog({ title: 'Discard this transfer?', body: 'Rows already embedded stay in the target space; the plan is abandoned and search is unchanged.', confirmLabel: 'Discard transfer', danger: true }))) return;
    setBusy(true);
    setStatus('');
    try {
      await adminCancelEmbeddingTransfer(transfer.transferId, adminKey);
      await load();
      setStatus('Transfer discarded. Search is unchanged.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to cancel the transfer');
    } finally {
      setBusy(false);
    }
  }

  async function remove(space: EmbeddingSpaceSummary) {
    if (!(await confirmDialog({ title: `Delete “${space.name}”?`, body: 'Its stored vectors are deleted with it. This cannot be undone.', confirmLabel: 'Delete space', danger: true }))) return;
    setBusy(true);
    setStatus('');
    try {
      await adminDeleteEmbeddingSpace(space.id, adminKey);
      await load();
      setStatus('Space deleted.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'failed to delete the space');
    } finally {
      setBusy(false);
    }
  }

  if (spaces === null) return <div className="status">Loading embedding spaces…</div>;

  return (
    <div className="embedding-spaces">
      <p className="status">
        A space is one provider, model and vector width. Search answers from the active space only. Activating another
        plans a transfer instead of switching immediately; the pointer flips when every searchable row has the target
        vector.
      </p>

      {openTransfer && (
        <div className="embedding-transfer-card">
          <div className="embedding-transfer-card__head">
            <strong>Transfer → {openTransfer.targetSpaceName}</strong>
            <span className={`embedding-pill embedding-pill--${openTransfer.status}`}>{openTransfer.status}</span>
          </div>
          <p className="status">
            {count(openTransfer.missingRows)} row(s) still missing this space ·{' '}
            {count(openTransfer.embeddedRows)} of {count(openTransfer.totalRows)} embedded by this transfer ·{' '}
            about {count(openTransfer.estimatedTokens)} tokens estimated, {count(openTransfer.processedTokens)} processed.
          </p>
          {openTransfer.lastError && <div className="error-banner">{openTransfer.lastError}</div>}
          <div className="embedding-transfer-card__actions">
            {(openTransfer.status === 'pending' || openTransfer.status === 'paused' || openTransfer.status === 'failed') && (
              <Button size="sm" onClick={() => void start(openTransfer)} disabled={busy}>
                {openTransfer.status === 'pending' ? 'Start transfer' : 'Resume'}
              </Button>
            )}
            {openTransfer.status === 'running' && (
              <Button size="sm" variant="quiet" onClick={() => void pause(openTransfer)} disabled={busy}>
                Stop
              </Button>
            )}
            {openTransfer.status !== 'running' && (
              <Button size="sm" variant="quiet" onClick={() => void cancel(openTransfer)} disabled={busy}>
                Discard
              </Button>
            )}
            <span className="status">
              {openTransfer.status === 'pending'
                ? 'Nothing has run yet — the numbers above are the plan.'
                : openTransfer.status === 'running'
                  ? 'The pointer has not moved. Search is still answering from the current active space.'
                  : 'Stopped. Rows already embedded are kept.'}
            </span>
          </div>
        </div>
      )}

      {status && <StatusText>{status}</StatusText>}

      <div className="embedding-space-list">
        {spaces.length === 0 && <EmptyState small>No embedding spaces yet.</EmptyState>}
        {spaces.map((space) => (
          <div key={space.id} className={`embedding-space${space.isActive ? ' is-active' : ''}`}>
            <div className="embedding-space__head">
              <strong>{space.name}</strong>
              {space.isActive && <span className="embedding-pill embedding-pill--active">active</span>}
              <span className="status">
                {space.provider} · {space.model} · {space.dimension} dimensions
              </span>
            </div>
            <p className="status">
              {count(space.coverage.embeddedRows)} of {count(space.coverage.totalRows)} searchable rows embedded
              {space.coverage.missingRows > 0
                ? ` · ${count(space.coverage.missingRows)} missing (~${count(space.coverage.estimatedTokens)} tokens)`
                : ' · complete'}
            </p>
            <div className="embedding-space__actions">
              {!space.isActive && (
                <Button size="sm" onClick={() => void activate(space)} disabled={busy || (openTransfer !== null && openTransfer.targetSpaceId !== space.id)}>
                  {space.openTransfer ? 'Resume plan' : 'Activate…'}
                </Button>
              )}
              {!space.isActive && !space.openTransfer && (
                <Button size="sm" variant="quiet" onClick={() => void remove(space)} disabled={busy}>
                  Delete
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="embedding-space-new">
        <h4>New embedding space</h4>
        <div className="connection-field">
          <label>
            Name
            <Input value={draft.name} onChange={(event) => updateDraft('name', event.target.value)} placeholder="voyage-4" />
          </label>
          <label>
            Provider
            <Select
              value={draft.provider}
              onChange={(event) => chooseProvider(event.target.value as EmbeddingProviderKind)}
            >
              {PROVIDERS.map((provider) => (
                <option key={provider.id} value={provider.id}>{provider.label}</option>
              ))}
            </Select>
          </label>
          <label>
            Model
            <Input value={draft.model} onChange={(event) => updateDraft('model', event.target.value)} />
          </label>
          <label>
            Dimensions
            <Input
              type="number"
              value={draft.dimension}
              onChange={(event) => updateDraft('dimension', event.target.value)}
            />
          </label>
          <div>
            <Button onClick={() => void create()} disabled={busy}>Create space</Button>
          </div>
        </div>
        <p className="status">
          Saving a space does not embed anything. Its API key is the shared credential for that provider
          (voyage_api_key or openai_api_key) in Settings → Credentials.
        </p>
      </div>
    </div>
  );
}
