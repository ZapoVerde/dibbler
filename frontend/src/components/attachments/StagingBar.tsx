/**
 * @file frontend/src/components/attachments/StagingBar.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns each staged file's promotion status and error while it is being promoted
 * @description
 * The row of staged-file cards between the chat history and the composer. ChatView's file-attach
 * button populates it and clears it once the message carrying the files is sent; this component
 * only draws the list it is handed and remembers what happened to each card meanwhile. It does not
 * own the attachments themselves — `attachments` and `onRemove` are the caller's — and it never
 * reads or uploads a file.
 *
 * The per-card state it does own is the promote status (`idle`, `saving`, `saved-note`,
 * `saved-document`, `error`) and the error message when a promote fails. Status is keyed by the
 * client-only `StagedFile.id`, not by array index, so removing a card from the middle of the row or
 * promoting one while others are staged never misattributes a result. That id exists only in the
 * browser and is never sent to the server.
 *
 * Staged attachments are transient by default: nothing is persisted server-side, so a file lives
 * only for the one turn it is sent with. The two promote buttons are the opt-in exception — they
 * call the same `create_note` / `save_document` tools the LLM itself can call, through the same
 * generic `callTool()` the Notes and Documents tabs use, so a promoted file becomes a first-class
 * note or document exactly like one created any other way.
 *
 * @api-declaration
 *   StagedFile — a `StagedAttachment` plus the client-only `id` used as its React key and status key;
 *     never sent to the server.
 *   Default export StagingBar({ attachments, apiKey, onRemove }) — renders one card per staged file
 *     with Save-to-Notes and Ingest-to-Documents actions plus a remove button, and returns null when
 *     there are no attachments. `onRemove(id)` is the caller's removal action.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state for per-file status and errors, and calls the tool API)
 *     state_ownership: [the per-staged-file promotion status and error message, keyed by StagedFile.id]
 *     external_io:     [POST /v1/tools/create_note and POST /v1/tools/save_document via api/client's callTool]
 */
import { useState } from 'react';
import { ApiError, callTool } from '../../api/client';
import type { StagedAttachment } from '../../api/types';
import { Button } from '../../ui';
import './StagingBar.css';

// A client-only id, never sent to the server — see ChatView's attachFiles(). Keying and per-card
// promotion state by this (rather than array index) keeps both correct when a card in the middle
// of the row is removed or mid-promotion while others are staged.
export interface StagedFile extends StagedAttachment {
  id: string;
}

interface StagingBarProps {
  attachments: StagedFile[];
  apiKey: string | null;
  onRemove: (id: string) => void;
}

type PromoteStatus = 'idle' | 'saving' | 'saved-note' | 'saved-document' | 'error';

// The row of staged-file cards between the chat history and the composer — populated by
// ChatView's file-attach button (uploadAttachment()), cleared once the message carrying them is
// sent. Nothing here is persisted server-side by default; see
// orchestrator/src/util/attachmentContext.ts's own preamble for why an attachment only ever lives
// for the one turn it's sent with. The two promotion buttons below are the opt-in exception —
// they call the same create_note/save_document tools the LLM itself can call, via the same
// generic callTool() the Notes/Documents tabs already use, so a promoted file becomes a first-
// class note or document exactly like one created any other way.
export default function StagingBar({ attachments, apiKey, onRemove }: StagingBarProps) {
  const [statusById, setStatusById] = useState<Record<string, PromoteStatus>>({});
  const [errorById, setErrorById] = useState<Record<string, string>>({});

  if (attachments.length === 0) return null;

  async function saveToNotes(file: StagedFile) {
    setStatusById((prev) => ({ ...prev, [file.id]: 'saving' }));
    try {
      await callTool('create_note', { title: file.filename, content: file.markdown }, apiKey);
      setStatusById((prev) => ({ ...prev, [file.id]: 'saved-note' }));
    } catch (err) {
      setErrorById((prev) => ({ ...prev, [file.id]: err instanceof ApiError ? err.message : 'failed to save note' }));
      setStatusById((prev) => ({ ...prev, [file.id]: 'error' }));
    }
  }

  async function ingestToDocuments(file: StagedFile) {
    setStatusById((prev) => ({ ...prev, [file.id]: 'saving' }));
    try {
      await callTool('save_document', { title: file.filename, content_markdown: file.markdown }, apiKey);
      setStatusById((prev) => ({ ...prev, [file.id]: 'saved-document' }));
    } catch (err) {
      setErrorById((prev) => ({
        ...prev,
        [file.id]: err instanceof ApiError ? err.message : 'failed to ingest document',
      }));
      setStatusById((prev) => ({ ...prev, [file.id]: 'error' }));
    }
  }

  return (
    <div className="staging-bar">
      {attachments.map((file) => {
        const status = statusById[file.id] ?? 'idle';
        const busy = status === 'saving';
        return (
          <div key={file.id} className="staged-card">
            <div className="staged-card-info">
              <span className="staged-card-filename">{file.filename}</span>
              <span className="staged-card-meta">
                {file.meta.totalLines} line{file.meta.totalLines === 1 ? '' : 's'} ·{' '}
                {file.meta.totalChars.toLocaleString()} chars
              </span>
              {file.truncated && (
                <span className="staged-card-truncated">Truncated — only the first part of this file will be sent.</span>
              )}
              <div className="staged-card-actions">
                <Button variant="quiet" type="button" disabled={busy} onClick={() => saveToNotes(file)}>
                  {status === 'saved-note' ? 'Saved to Notes' : 'Save to Notes'}
                </Button>
                <Button variant="quiet" type="button" disabled={busy} onClick={() => ingestToDocuments(file)}>
                  {status === 'saved-document' ? 'Ingested' : 'Ingest to Documents'}
                </Button>
              </div>
              {status === 'error' && <span className="staged-card-error">{errorById[file.id]}</span>}
            </div>
            <Button
              variant="icon"
              className="staged-card-remove"
              title={`Remove ${file.filename}`}
              onClick={() => onRemove(file.id)}
            >
              &times;
            </Button>
          </div>
        );
      })}
    </div>
  );
}
