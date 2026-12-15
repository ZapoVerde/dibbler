/**
 * @file frontend/src/views/chat/ChatSettingsPreview.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the prompt-stack context preview modal
 * @description
 * The preview modal moved verbatim out of ChatSettings. It renders exactly the preview payload it
 * is given (or nothing when there is none) and closes through its one callback; it owns no state
 * and never fetches the preview itself.
 *
 * @api-declaration
 * ChatSettingsPreview (default) — props: preview (null closes the modal), onClose.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import { Button, Modal } from '../../ui';
import type { PromptStackPreview } from '../../api/types';

interface ChatSettingsPreviewProps {
  preview: PromptStackPreview | null;
  setPreview: (preview: PromptStackPreview | null) => void;
}

export default function ChatSettingsPreview({ preview, setPreview }: ChatSettingsPreviewProps) {
  return (
    <>
      {preview && (
        <Modal className="prompt-preview-modal" onBackdropClick={() => setPreview(null)}>
      <h3>Context preview</h3>
      {!preview.found && <p>{preview.reason}</p>}
      {preview.found && !preview.fallback && (
        <>
          <p className="prompt-preview-meta">
            {preview.fallback ? 'No stack selected · fallback context' : preview.stackName} · {preview.items.length} rendered slot{preview.items.length === 1 ? '' : 's'} ·{' '}
            {Math.ceil(preview.systemPrompt.length / 4).toLocaleString()} est. tokens
            {preview.historyInStack ? ' · history is inside the stack' : ' · history is passed as messages'}
            {preview.historyKeptAsMessages ? ' · images kept history as messages' : ''}
          </p>
          <div className="prompt-preview-items">
            {preview.items.map((item, index) => (
              <details key={index} open={index === 0}>
                <summary>
                  {index + 1}. {item.label || item.markerKey || 'Custom block'}
                  <span className="prompt-preview-tokens">{Math.ceil(item.content.length / 4).toLocaleString()} tk</span>
                </summary>
                <pre>{item.content}</pre>
              </details>
            ))}
          </div>
          {preview.messages.length > 0 && (
            <details className="prompt-preview-messages">
              <summary>Messages passed alongside ({preview.messages.length})</summary>
              {preview.messages.map((message, index) => (
                <pre key={index}>{`[${message.role}]\n${message.content}`}</pre>
              ))}
            </details>
          )}
        </>
      )}
      <div className="prompt-preview-close">
        <Button type="button" onClick={() => setPreview(null)}>Close</Button>
      </div>
        </Modal>
      )}
    </>
  );
}
