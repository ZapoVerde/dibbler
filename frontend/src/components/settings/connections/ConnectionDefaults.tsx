/**
 * @file frontend/src/components/settings/connections/ConnectionDefaults.tsx
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the read-only defaults report (loads the Vision and memory settings)
 * @description
 * The Defaults tab answers one question: what is primary and what is fallback, right now. It sets
 * nothing. Each family's own tab owns its controls — Text LLMs (chat primary/fallback), Grounding
 * (research primary/fallback), Image LLMs (per-purpose primary) and Decision Models (default) — and
 * the Vision and Chat Memory pages keep their own model/connection pickers. Duplicating those
 * controls here made two places to look and two ways to save the same fact.
 *
 * The report reads the same lists the family tabs already load, plus the Vision and memory configs.
 * A row with no fallback prints an em dash rather than inventing one: Decision, Memory and Image
 * genuinely have no second choice today.
 *
 * @api-declaration ConnectionDefaults — props: adminKey, connections, imageConnections,
 *   groundingConnections, decisionModels.
 *
 * @contract
 *   assertions:
 *     purity:          impure (loads the Vision and memory settings via api/client)
 *     state_ownership: [loaded Vision and memory configs]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import { ApiError, adminGetChatMemorySettings, adminGetVisionSettings } from '../../../api/client';
import type {
  ChatMemorySettings,
  DecisionModelSummary,
  GroundingConnectionSummary,
  ImageConnectionPurpose,
  ImageConnectionSummary,
  LlmConnectionSummary,
  VisionConfig,
} from '../../../api/types';

interface Props {
  adminKey: string | null;
  connections: LlmConnectionSummary[];
  imageConnections: ImageConnectionSummary[];
  groundingConnections: GroundingConnectionSummary[];
  decisionModels: DecisionModelSummary[];
}

const PURPOSES: { id: ImageConnectionPurpose; label: string }[] = [
  { id: 'background', label: 'background' },
  { id: 'portrait', label: 'portrait' },
  { id: 'bgrm', label: 'background removal' },
];

function connectionLabel(row: { name: string; model: string } | undefined): string {
  return row ? `${row.name} · ${row.model}` : '—';
}

export default function ConnectionDefaults({
  adminKey,
  connections,
  imageConnections,
  groundingConnections,
  decisionModels,
}: Props) {
  const [vision, setVision] = useState<VisionConfig | null>(null);
  const [memory, setMemory] = useState<ChatMemorySettings | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([adminGetVisionSettings(adminKey), adminGetChatMemorySettings(adminKey)])
      .then(([visionConfig, memoryConfig]) => {
        if (cancelled) return;
        setVision(visionConfig);
        setMemory(memoryConfig);
        setError('');
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'failed to load defaults');
      });
    return () => {
      cancelled = true;
    };
  }, [adminKey]);

  if (error) return <div className="error-banner">{error}</div>;
  if (!vision || !memory) return <div className="status">Loading defaults…</div>;

  const chat = connections.find((row) => row.isActive);
  const chatFallback = connections.find((row) => row.isFallback);
  const grounding = groundingConnections.find((row) => row.isActive);
  const groundingFallback = groundingConnections.find((row) => row.isFallback);
  const decision = decisionModels.find((row) => row.isDefault);
  const visionModel = vision.models.find((option) => option.id === vision.modelId);
  const visionFallback = vision.models.find((option) => option.id === vision.fallbackModelId);
  const memoryName = memory.connectionMode === 'explicit'
    ? memory.connections.find((row) => row.id === memory.connectionId)?.name ?? '—'
    : 'Active connection';

  return (
    <fieldset>
      <legend>Defaults</legend>
      <p className="status">
        Read-only. Set each default on its own tab — Text LLMs, Vision, Image LLMs, Grounding or
        Decision Models — or on the Vision and Chat Memory pages. Vision's row is the reader that
        ingests an image; it is its own family so editing a chat connection cannot change it.
      </p>
      <table>
        <thead>
          <tr>
            <th>Type</th>
            <th>Primary</th>
            <th>Fallback</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chat</td>
            <td>{connectionLabel(chat)}</td>
            <td>{chatFallback?.name ?? '—'}</td>
          </tr>
          <tr>
            <td>Grounding</td>
            <td>{connectionLabel(grounding)}</td>
            <td>{groundingFallback?.name ?? '—'}</td>
          </tr>
          <tr>
            <td>Vision</td>
            <td>{visionModel ? `${visionModel.connectionName} · ${visionModel.model}` : vision.modelId ?? '—'}</td>
            <td>{visionFallback ? `${visionFallback.connectionName} · ${visionFallback.model}` : vision.fallbackModelId ?? '—'}</td>
          </tr>
          <tr>
            <td>Decision</td>
            <td>{decision?.name ?? '—'}</td>
            <td>—</td>
          </tr>
          <tr>
            <td>Memory</td>
            <td>{memoryName}</td>
            <td>—</td>
          </tr>
          {PURPOSES.map((purpose) => {
            const active = imageConnections.find((row) => row.purpose === purpose.id && row.isActive);
            return (
              <tr key={purpose.id}>
                <td>Image · {purpose.label}</td>
                <td>{connectionLabel(active)}</td>
                <td>—</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </fieldset>
  );
}
