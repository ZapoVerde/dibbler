/**
 * @file frontend/src/components/canvas/CanvasPanel.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — the canvas panel beside a chat; holds only display state
 * @description
 * The split-screen document panel that sits next to a Chat conversation. Which note it shows is
 * entirely server-decided (chat_sessions.canvas_note_id, set via a tool's focusHint): this component
 * never chooses a note, it renders whatever note id it is handed. Loading and saving the note happen
 * in NoteEditor, and the refreshToken/dirty-guard behaviour that decides whether a completed turn
 * replaces an in-progress edit is NoteEditor's own.
 *
 * Its local state is display-only. `content` is a copy of the note text, tracked rather than owned
 * via NoteEditor's onContentChange, so the header's copy button has something to put on the
 * clipboard; `copied` is the brief "Copied" acknowledgement after a successful copy. Neither
 * outlives what is drawn, which is why this stays Pure Presentation rather than Stateful Owner.
 *
 * @api-declaration
 *   CanvasPanel (default) — props: apiKey, tabId?, noteId, refreshToken, onClose. Renders the panel
 *   header (title, copy, close) around a NoteEditor for noteId. CanvasPanelProps is the local
 *   (unexported) shape of those props.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out; the local state only holds the current note
 *                      text for the copy button and the transient "Copied" flag)
 *     state_ownership: []
 *     external_io:     [the toast store on a blocked clipboard write]
 */
import { useState } from 'react';
import { Button, showToast } from '../../ui';
import NoteEditor from '../notes/NoteEditor';
import './CanvasPanel.css';

interface CanvasPanelProps {
  apiKey: string | null;
  /** The owning chat tab, so an unsaved note edit makes the tab's close action ask first. */
  tabId?: string;
  noteId: string;
  /** Bumped once per completed chat turn (ChatView) so the panel re-fetches and shows the LLM's
   *  latest edit, unless the user has an unsaved local edit in progress (NoteEditor's own dirty
   *  guard handles that). */
  refreshToken: number;
  onClose: () => void;
}

// Canvas: the split-screen document panel next to the Chat conversation (ChatGPT Canvas's own
// UX, not a fenced-code-block trick — see the plan this was built from). Which note to show is
// entirely server-decided (chat_sessions.canvas_note_id, set via a tool's focusHint) — this
// component just renders whatever note id it's handed.
export default function CanvasPanel({ apiKey, tabId, noteId, refreshToken, onClose }: CanvasPanelProps) {
  // Tracked here (not owned) via NoteEditor's onContentChange — this panel never edits the note
  // itself, just needs the current text on hand for the copy button below.
  const [content, setContent] = useState('');
  const [copied, setCopied] = useState(false);

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      showToast({
        tone: 'danger',
        message: 'Could not copy the note',
        detail: 'The browser blocked clipboard access.',
      });
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="canvas-panel">
      <div className="canvas-panel-header">
        <span className="canvas-panel-title">Canvas</span>
        <div className="canvas-panel-header-actions">
          <button
            className="canvas-panel-copy"
            title="Copy note content"
            disabled={!content}
            onClick={copyContent}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <Button variant="icon" className="canvas-panel-close" title="Close canvas" onClick={onClose}>
            &times;
          </Button>
        </div>
      </div>
      <div className="canvas-panel-content">
        <NoteEditor
          apiKey={apiKey}
          tabId={tabId}
          noteId={noteId}
          refreshToken={refreshToken}
          onContentChange={setContent}
        />
      </div>
    </div>
  );
}
