/**
 * @file frontend/src/views/chat/ChatComposerBar.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the chat input row (attach, composer, send/stop/resend)
 * @description
 * The form beneath the staging bars moved verbatim out of ChatView: the hidden file input, the
 * paperclip, the ChatComposer instance and the one send/stop/resend button. It owns no state; the
 * draft lives in ChatComposer and every handler is a prop. Which button shows and whether Send is
 * enabled are derived by the caller and passed in.
 *
 * @api-declaration
 * ChatComposerBar (default) — props: file input/composer refs, attach/spend handlers, the
 *   stopping/busy/canResend flags and the staged counts that gate Send.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { RefObject } from 'react';
import ChatComposer, { type ChatComposerHandle } from '../../components/chat/ChatComposer';
import type { StagedFile } from '../../components/attachments/StagingBar';
import type { StagedImageFile } from '../../components/attachments/ImageStagingBar';

interface ChatComposerBarProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  attaching: boolean;
  attachFiles: (fileList: FileList | File[] | null) => void;
  composerRef: RefObject<ChatComposerHandle | null>;
  send: () => void;
  handleComposerEmptyChange: (isEmpty: boolean) => void;
  stopping: boolean;
  busy: boolean;
  canResend: boolean;
  resendLastTurn: () => void;
  stopTurn: () => void;
  composerHasText: boolean;
  stagedFiles: StagedFile[];
  stagedImages: StagedImageFile[];
}

export default function ChatComposerBar({
  fileInputRef,
  attaching,
  attachFiles,
  composerRef,
  send,
  handleComposerEmptyChange,
  stopping,
  busy,
  canResend,
  resendLastTurn,
  stopTurn,
  composerHasText,
  stagedFiles,
  stagedImages,
}: ChatComposerBarProps) {
  return (
    <form
      className="chat-input"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          attachFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        className="chat-attach-button"
        title="Attach a file or image"
        disabled={attaching}
        onClick={() => fileInputRef.current?.click()}
      >
        📎
      </button>
      <ChatComposer
        ref={composerRef}
        onSend={send}
        onEmptyChange={handleComposerEmptyChange}
        disabled={stopping}
        autoFocus
        onPasteFiles={attachFiles}
        onDropFiles={attachFiles}
      />
      {busy ? (
        <button
          type="button"
          className="chat-send-button chat-stop-button"
          title="Stop generating"
          aria-label="Stop generating"
          onClick={stopTurn}
          disabled={stopping}
        >
          <span className="chat-send-label">Stop</span>
          <span className="chat-send-icon" aria-hidden="true">■</span>
        </button>
      ) : canResend ? (
        <button
          type="button"
          className="chat-send-button chat-resend-button"
          title="Resend your last message"
          aria-label="Resend your last message"
          onClick={resendLastTurn}
        >
          <span className="chat-send-label">Resend</span>
          <span className="chat-send-icon" aria-hidden="true">↻</span>
        </button>
      ) : (
        <button
          type="submit"
          className="chat-send-button"
          disabled={!composerHasText && stagedFiles.length === 0 && stagedImages.length === 0}
        >
          <span className="chat-send-label">Send</span>
          <span className="chat-send-icon" aria-hidden="true">➤</span>
        </button>
      )}
    </form>
  );
}
