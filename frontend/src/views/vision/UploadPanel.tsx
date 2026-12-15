/**
 * @file frontend/src/views/vision/UploadPanel.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the vision "Add images" card
 * @description
 * Draws the file input and its Choose images button, and forwards the chosen FileList upward.
 * It does not read or upload anything itself; VisionView owns the in-flight upload and the ref.
 * The JSX is the view's original card moved here unchanged.
 *
 * @api-declaration
 * UploadPanel — props are the file input ref, the upload handler, and whether an upload is running.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RefObject } from 'react';

interface UploadPanelProps {
  fileInput: RefObject<HTMLInputElement | null>;
  upload: (files: FileList | null) => void;
  uploading: boolean;
}

export default function UploadPanel({ fileInput, upload, uploading }: UploadPanelProps) {
  return (
    <section className="vision-card">
      <div className="vision-card-head">
        <div>
          <h2>Add images</h2>
          <p className="vision-hint">
            Photos of receipts, documents, or anything else. Each is read once and stored; re-adding the
            same image is a no-op.
          </p>
        </div>
      </div>
      <div className="vision-actions">
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          className="vision-file"
          onChange={(event) => upload(event.target.files)}
          disabled={uploading}
        />
        <button
          className="vision-btn primary"
          onClick={() => fileInput.current?.click()}
          disabled={uploading}
        >
          {uploading ? 'Reading…' : 'Choose images'}
        </button>
      </div>
    </section>
  );
}
