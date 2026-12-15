/**
 * @file frontend/src/components/settings/ChatMemoryPanel.tsx
 * @stamp 2026-10-28
 * @architectural-role Stateful Owner — the Chat Memory tab of Settings
 * @description
 * The rolling summarize/recall pipeline's configuration: connection override, live-window/sync
 * cadence, and the three stage prompts. Saving sends only fields that actually changed, so an
 * untouched prompt keeps its default rather than becoming a silent override.
 *
 * @api-declaration ChatMemoryPanel — props: adminKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [loaded memory settings, connection/window/prompt drafts, save status]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import {
  ApiError,
  adminGetActiveProfile,
  adminGetChatMemorySettings,
  adminSetChatMemorySettings,
} from '../../api/client';
import type { ChatMemorySettings } from '../../api/types';
import { Button, Select } from '../../ui';

interface ChatMemoryPanelProps {
  adminKey: string | null;
}

export default function ChatMemoryPanel({ adminKey }: ChatMemoryPanelProps) {
  const [settings, setSettings] = useState<ChatMemorySettings | null>(null);
  const [activeConnectionName, setActiveConnectionName] = useState('');
  const [loadError, setLoadError] = useState('');
  const [selectedConnectionId, setSelectedConnectionId] = useState('');
  const [selectedLiveWindowPairs, setSelectedLiveWindowPairs] = useState('');
  const [selectedSyncEveryPairs, setSelectedSyncEveryPairs] = useState('');
  const [selectedChunkSummaryPrompt, setSelectedChunkSummaryPrompt] = useState('');
  const [selectedDistillPrompt, setSelectedDistillPrompt] = useState('');
  const [selectedWorkspaceMemoryPrompt, setSelectedWorkspaceMemoryPrompt] = useState('');
  const [status, setStatus] = useState('');

  function apply(next: ChatMemorySettings) {
    setSettings(next);
    setSelectedConnectionId(next.connectionId ?? '');
    setSelectedLiveWindowPairs(next.liveWindowPairs === null ? '' : String(next.liveWindowPairs));
    setSelectedSyncEveryPairs(next.syncEveryPairs === null ? '' : String(next.syncEveryPairs));
    setSelectedChunkSummaryPrompt(next.chunkSummaryPrompt);
    setSelectedDistillPrompt(next.distillPrompt);
    setSelectedWorkspaceMemoryPrompt(next.workspaceMemoryPrompt);
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [memorySettings, active] = await Promise.all([
          adminGetChatMemorySettings(adminKey),
          adminGetActiveProfile(adminKey),
        ]);
        if (cancelled) return;
        apply(memorySettings);
        setActiveConnectionName(active.connections.find((row) => row.isActive)?.name ?? active.activeProfile);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'failed to load chat memory settings');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adminKey]);

  async function save() {
    if (!settings) return;
    const patch: Parameters<typeof adminSetChatMemorySettings>[0] = {};
    const connectionMode = selectedConnectionId ? 'explicit' : 'application-default';
    if (connectionMode !== settings.connectionMode || selectedConnectionId !== (settings.connectionId ?? '')) {
      patch.connection_mode = connectionMode;
      if (selectedConnectionId) patch.connection_id = selectedConnectionId;
    }
    const liveWindowPairs = Number(selectedLiveWindowPairs);
    if (selectedLiveWindowPairs && liveWindowPairs !== settings.liveWindowPairs) {
      patch.live_window_pairs = liveWindowPairs;
    }
    const syncEveryPairs = Number(selectedSyncEveryPairs);
    if (selectedSyncEveryPairs && syncEveryPairs !== settings.syncEveryPairs) {
      patch.sync_every_pairs = syncEveryPairs;
    }
    if (selectedChunkSummaryPrompt !== settings.chunkSummaryPrompt) {
      patch.chunk_summary_prompt = selectedChunkSummaryPrompt;
    }
    if (selectedDistillPrompt !== settings.distillPrompt) patch.distill_prompt = selectedDistillPrompt;
    if (selectedWorkspaceMemoryPrompt !== settings.workspaceMemoryPrompt) {
      patch.workspace_memory_prompt = selectedWorkspaceMemoryPrompt;
    }
    if (Object.keys(patch).length === 0) return;

    setStatus('');
    try {
      apply(await adminSetChatMemorySettings(patch, adminKey));
    } catch (err) {
      setStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }
    setStatus('Saved — takes effect on the next sync tick, no restart needed.');
  }

  function resetPrompt(field: 'chunkSummaryPrompt' | 'distillPrompt' | 'workspaceMemoryPrompt') {
    if (field === 'chunkSummaryPrompt') setSelectedChunkSummaryPrompt('');
    if (field === 'distillPrompt') setSelectedDistillPrompt('');
    if (field === 'workspaceMemoryPrompt') setSelectedWorkspaceMemoryPrompt('');
  }

  if (loadError) return <div className="error-banner">{loadError}</div>;
  if (!settings) return <div className="status">Loading chat memory settings…</div>;

  return (
    <fieldset>
      <legend>Chat Memory</legend>
      <label>
        Connection
        <br />
        <Select value={selectedConnectionId} onChange={(e) => setSelectedConnectionId(e.target.value)}>
          <option value="">(workspace default{activeConnectionName ? ` — ${activeConnectionName}` : ''})</option>
          {settings.connections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.name}
            </option>
          ))}
        </Select>
        <span className="model-connection-note">
          Which connection runs the rolling summarize/recall pipeline's calls — leave blank to use the active
          connection.
        </span>
      </label>
      <br />
      <div className="settings-row">
        <label>
          Live window (turn pairs)
          <input
            type="number"
            min="1"
            value={selectedLiveWindowPairs}
            onChange={(e) => setSelectedLiveWindowPairs(e.target.value)}
            placeholder="8"
          />
        </label>
        <label>
          Sync every (turn pairs)
          <input
            type="number"
            min="1"
            value={selectedSyncEveryPairs}
            onChange={(e) => setSelectedSyncEveryPairs(e.target.value)}
            placeholder="8"
          />
        </label>
      </div>
      <div className="status">
        Live window: how many of the most recent turn pairs stay in full view. Sync every: how many pairs accumulate
        past that before the next chunk/summarize/distill pass runs.
      </div>
      <br />
      <label>
        Chunk summary prompt {settings.chunkSummaryPromptIsDefault && <em>(default)</em>}
        <textarea
          value={selectedChunkSummaryPrompt}
          onChange={(e) => setSelectedChunkSummaryPrompt(e.target.value)}
          rows={3}
        />
      </label>
      <Button type="button" onClick={() => resetPrompt('chunkSummaryPrompt')}>
        Reset to default
      </Button>
      <br />
      <label>
        Key-ideas digest prompt {settings.distillPromptIsDefault && <em>(default)</em>}
        <textarea
          value={selectedDistillPrompt}
          onChange={(e) => setSelectedDistillPrompt(e.target.value)}
          rows={3}
        />
      </label>
      <Button type="button" onClick={() => resetPrompt('distillPrompt')}>
        Reset to default
      </Button>
      <br />
      <label>
        Long-term memory prompt {settings.workspaceMemoryPromptIsDefault && <em>(default)</em>}
        <textarea
          value={selectedWorkspaceMemoryPrompt}
          onChange={(e) => setSelectedWorkspaceMemoryPrompt(e.target.value)}
          rows={3}
        />
      </label>
      <Button type="button" onClick={() => resetPrompt('workspaceMemoryPrompt')}>
        Reset to default
      </Button>
      <br />
      <Button onClick={save}>Save</Button>
      <div className="status">{status}</div>
    </fieldset>
  );
}
