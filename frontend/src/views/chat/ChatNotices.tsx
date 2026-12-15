/**
 * @file frontend/src/views/chat/ChatNotices.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the error banner and download notice above the header
 * @description
 * The two transient notices from ChatView's main column, moved verbatim. The error text and the
 * download message arrive as props, as does the one dismiss callback; it owns no state and decides
 * nothing about what is worth showing.
 *
 * @api-declaration
 * ChatNotices (default) — props: error (null hides), downloadNotice ('' hides), onDismissDownload.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

interface ChatNoticesProps {
  error: string | null;
  downloadNotice: string;
  setDownloadNotice: (notice: string) => void;
}

export default function ChatNotices({ error, downloadNotice, setDownloadNotice }: ChatNoticesProps) {
  return (
    <>
      {error && <div className="error-banner">{error}</div>}
      {downloadNotice && (
        <div className="chat-download-notice" role="status">
          {downloadNotice}
          <button type="button" onClick={() => setDownloadNotice('')} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
    </>
  );
}
