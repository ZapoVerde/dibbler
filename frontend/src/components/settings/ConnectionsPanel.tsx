/**
 * @file frontend/src/components/settings/ConnectionsPanel.tsx
 * @stamp 2026-11-01
 * @architectural-role Stateful Owner — the Connections tab shell
 * @description
 * One page for every named connection family and the defaults that point at them. The shell owns
 * only which family/tab is showing and the loaded lists; each editor owns its own draft, and the
 * defaults panel owns its own independent saves. Nothing here restarts the process: every consumer
 * resolves the active row or stored selection live.
 *
 * @api-declaration ConnectionsPanel — props: adminKey.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [active tab, loaded connection/image/decision lists, selected ids]
 *     external_io:     [HTTP]
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  adminListConnections,
  adminListDecisionModels,
  adminListGroundingConnections,
  adminListImageConnections,
  adminListVisionConnections,
} from '../../api/client';
import type {
  DecisionModelSummary,
  GroundingConnectionSummary,
  ImageConnectionSummary,
  LlmConnectionSummary,
  VisionConnectionSummary,
} from '../../api/types';
import { Button, EmptyState } from '../../ui';
import ConnectionDefaults from './connections/ConnectionDefaults';
import TextConnectionEditor from './connections/TextConnectionEditor';
import ImageConnectionEditor from './connections/ImageConnectionEditor';
import GroundingConnectionEditor from './connections/GroundingConnectionEditor';
import VisionConnectionEditor from './connections/VisionConnectionEditor';
import DecisionModelEditor from './connections/DecisionModelEditor';
import EmbeddingSpacesPanel from './connections/EmbeddingSpacesPanel';
import './ConnectionsPanel.css';

interface ConnectionsPanelProps {
  adminKey: string | null;
}

type Tab = 'defaults' | 'text' | 'image' | 'decision' | 'grounding' | 'vision' | 'embeddings';
const NEW = 'new';

export default function ConnectionsPanel({ adminKey }: ConnectionsPanelProps) {
  const [tab, setTab] = useState<Tab>('defaults');
  const [connections, setConnections] = useState<LlmConnectionSummary[] | null>(null);
  const [images, setImages] = useState<ImageConnectionSummary[] | null>(null);
  const [grounding, setGrounding] = useState<GroundingConnectionSummary[] | null>(null);
  const [vision, setVision] = useState<VisionConnectionSummary[] | null>(null);
  const [decisions, setDecisions] = useState<DecisionModelSummary[] | null>(null);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [selectedGrounding, setSelectedGrounding] = useState<string | null>(null);
  const [selectedVision, setSelectedVision] = useState<string | null>(null);
  const [selectedDecision, setSelectedDecision] = useState<string | null>(null);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [text, image, grounding, visionRows, decision] = await Promise.all([
        adminListConnections(adminKey),
        adminListImageConnections(adminKey),
        adminListGroundingConnections(adminKey),
        adminListVisionConnections(adminKey),
        adminListDecisionModels(adminKey),
      ]);
      setConnections(text);
      setImages(image);
      setGrounding(grounding);
      setVision(visionRows);
      setDecisions(decision);
      setError('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load connections');
    }
  }, [adminKey]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (error && connections === null) return <div className="error-banner">{error}</div>;
  if (connections === null || images === null || grounding === null || vision === null || decisions === null) {
    return <div className="status">Loading connections…</div>;
  }

  function newItem() {
    if (tab === 'text') setSelectedText(NEW);
    else if (tab === 'image') setSelectedImage(NEW);
    else if (tab === 'grounding') setSelectedGrounding(NEW);
    else if (tab === 'vision') setSelectedVision(NEW);
    else if (tab === 'decision') setSelectedDecision(NEW);
  }

  const textSelected = connections.find((connection) => connection.id === selectedText) ?? null;
  const imageSelected = images.find((connection) => connection.id === selectedImage) ?? null;
  const groundingSelected = grounding.find((connection) => connection.id === selectedGrounding) ?? null;
  const visionSelected = vision.find((connection) => connection.id === selectedVision) ?? null;
  const decisionSelected = decisions.find((model) => model.id === selectedDecision) ?? null;
  // A blank editor used to render whenever nothing was selected, so Save looked available but the
  // text form silently did nothing (and the other two threw on `selected!.id`). Only mount an
  // editor for a real row or an explicit New draft; otherwise show a prompt.
  const textEditing = textSelected !== null || selectedText === NEW;
  const imageEditing = imageSelected !== null || selectedImage === NEW;
  const groundingEditing = groundingSelected !== null || selectedGrounding === NEW;
  const visionEditing = visionSelected !== null || selectedVision === NEW;
  const decisionEditing = decisionSelected !== null || selectedDecision === NEW;

  return (
    <div className="connections-settings">
      <div className="settings-row">
        <Button variant="quiet" active={tab === 'defaults'} onClick={() => setTab('defaults')}>Defaults</Button>
        <Button variant="quiet" active={tab === 'text'} onClick={() => setTab('text')}>Text LLMs</Button>
        <Button variant="quiet" active={tab === 'image'} onClick={() => setTab('image')}>Image LLMs</Button>
        <Button variant="quiet" active={tab === 'vision'} onClick={() => setTab('vision')}>Vision</Button>
        <Button variant="quiet" active={tab === 'grounding'} onClick={() => setTab('grounding')}>Grounding</Button>
        <Button variant="quiet" active={tab === 'decision'} onClick={() => setTab('decision')}>Decision Models</Button>
        <Button variant="quiet" active={tab === 'embeddings'} onClick={() => setTab('embeddings')}>Embeddings</Button>
      </div>
      {error && <div className="error-banner">{error}</div>}

      {tab === 'defaults' && (
        <ConnectionDefaults
          adminKey={adminKey}
          connections={connections}
          imageConnections={images}
          groundingConnections={grounding}
          decisionModels={decisions}
        />
      )}

      {tab === 'embeddings' && <EmbeddingSpacesPanel adminKey={adminKey} />}

      {tab !== 'defaults' && tab !== 'embeddings' && (
        <div className="connections-two-pane">
          <div className="connections-list">
            <div className="connections-list__actions">
              <Button size="sm" variant="create" onClick={newItem}>
                {tab === 'text'
                  ? 'New text connection'
                  : tab === 'image'
                    ? 'New image connection'
                    : tab === 'grounding'
                      ? 'New grounding connection'
                      : tab === 'vision'
                        ? 'New vision connection'
                        : 'New decision model'}
              </Button>
            </div>
            {tab === 'text' && connections.length === 0 && (
              <EmptyState small>No text connections yet.</EmptyState>
            )}
            {tab === 'image' && images.length === 0 && (
              <EmptyState small>No image connections yet.</EmptyState>
            )}
            {tab === 'grounding' && grounding.length === 0 && (
              <EmptyState small>No grounding connections yet.</EmptyState>
            )}
            {tab === 'vision' && vision.length === 0 && (
              <EmptyState small>No vision connections yet — add one to read images.</EmptyState>
            )}
            {tab === 'decision' && decisions.length === 0 && (
              <EmptyState small>No Decision Models yet.</EmptyState>
            )}
            {tab === 'text' && connections.map((connection) => (
              <button
                key={connection.id}
                type="button"
                className={`connections-row${selectedText === connection.id ? ' active' : ''}`}
                onClick={() => setSelectedText(connection.id)}
              >
                <span>{connection.name}</span>
                <span>{connection.kind}{connection.isActive ? ' · active' : ''}{connection.isFallback ? ' · fallback' : ''}</span>
                {connection.usesProviderCredential && !connection.providerCredentialConfigured && <span>⚠ credential</span>}
              </button>
            ))}
            {tab === 'image' && images.map((connection) => (
              <button
                key={connection.id}
                type="button"
                className={`connections-row${selectedImage === connection.id ? ' active' : ''}`}
                onClick={() => setSelectedImage(connection.id)}
              >
                <span>{connection.name}</span>
                <span>{connection.kind} · {connection.purpose}{connection.isActive ? ' · active' : ''}</span>
              </button>
            ))}
            {tab === 'grounding' && grounding.map((connection) => (
              <button
                key={connection.id}
                type="button"
                className={`connections-row${selectedGrounding === connection.id ? ' active' : ''}`}
                onClick={() => setSelectedGrounding(connection.id)}
              >
                <span>{connection.name}</span>
                <span>{connection.kind}{connection.isActive ? ' · active' : ''}{connection.isFallback ? ' · fallback' : ''}</span>
                {!connection.hasApiKey && <span>⚠ credential</span>}
              </button>
            ))}
            {tab === 'vision' && vision.map((connection) => (
              <button
                key={connection.id}
                type="button"
                className={`connections-row${selectedVision === connection.id ? ' active' : ''}`}
                onClick={() => setSelectedVision(connection.id)}
              >
                <span>{connection.name}</span>
                <span>
                  {connection.kind} · {connection.model}
                  {connection.isActive ? ' · default' : ''}
                  {connection.isPrimary ? ' · primary' : ''}
                  {connection.isFallback ? ' · fallback' : ''}
                </span>
                {!connection.hasApiKey && <span>⚠ credential</span>}
              </button>
            ))}
            {tab === 'decision' && decisions.map((model) => (
              <button
                key={model.id}
                type="button"
                className={`connections-row${selectedDecision === model.id ? ' active' : ''}`}
                onClick={() => setSelectedDecision(model.id)}
              >
                <span>{model.name}</span>
                <span>{model.provider === 'llm-connection' ? model.connectionName ?? 'connection' : 'native'}{model.isDefault ? ' · default' : ''}</span>
              </button>
            ))}
          </div>
          <div className="connections-editor">
            {tab === 'text' && (textEditing ? (
              <TextConnectionEditor
                selected={textSelected}
                isNew={selectedText === NEW}
                adminKey={adminKey}
                onSaved={(id) => { setSelectedText(id); void loadAll(); }}
                onDeleted={() => { setSelectedText(null); void loadAll(); }}
                onCancel={() => setSelectedText(null)}
              />
            ) : (
              <EmptyState>Choose a text connection from the list, or create a new one.</EmptyState>
            ))}
            {tab === 'image' && (imageEditing ? (
              <ImageConnectionEditor
                selected={imageSelected}
                isNew={selectedImage === NEW}
                adminKey={adminKey}
                onSaved={(id) => { setSelectedImage(id); void loadAll(); }}
                onDeleted={() => { setSelectedImage(null); void loadAll(); }}
                onCancel={() => setSelectedImage(null)}
              />
            ) : (
              <EmptyState>Choose an image connection from the list, or create a new one.</EmptyState>
            ))}
            {tab === 'grounding' && (groundingEditing ? (
              <GroundingConnectionEditor
                selected={groundingSelected}
                isNew={selectedGrounding === NEW}
                adminKey={adminKey}
                onSaved={(id) => { setSelectedGrounding(id); void loadAll(); }}
                onDeleted={() => { setSelectedGrounding(null); void loadAll(); }}
                onCancel={() => setSelectedGrounding(null)}
              />
            ) : (
              <EmptyState>Choose a grounding connection from the list, or create a new one.</EmptyState>
            ))}
            {tab === 'vision' && (visionEditing ? (
              <VisionConnectionEditor
                selected={visionSelected}
                isNew={selectedVision === NEW}
                adminKey={adminKey}
                onSaved={(id) => { setSelectedVision(id); void loadAll(); }}
                onDeleted={() => { setSelectedVision(null); void loadAll(); }}
                onCancel={() => setSelectedVision(null)}
              />
            ) : (
              <EmptyState>Choose a vision connection from the list, or create a new one.</EmptyState>
            ))}
            {tab === 'decision' && (decisionEditing ? (
              <DecisionModelEditor
                connections={connections}
                selected={decisionSelected}
                isNew={selectedDecision === NEW}
                adminKey={adminKey}
                onSaved={(id) => { setSelectedDecision(id); void loadAll(); }}
                onDeleted={() => { setSelectedDecision(null); void loadAll(); }}
                onCancel={() => setSelectedDecision(null)}
              />
            ) : (
              <EmptyState>Choose a Decision Model from the list, or create a new one.</EmptyState>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
