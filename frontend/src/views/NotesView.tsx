/**
 * @file frontend/src/views/NotesView.tsx
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — the notes editor half of the master-detail split
 * @description
 * The detail half of the notes master-detail split. Browsing, search, create, and delete all live
 * in the sidebar's NotesBrowser; this view only decides what the detail pane shows for the note
 * the sidebar has selected — NoteEditor when there is one, an empty-state prompt when there is
 * not.
 *
 * It owns none of the editing. The actual title/content editor is NoteEditor (components/notes/),
 * shared with Canvas's panel (ChatView's CanvasPanel) so both surfaces fetch, edit, and save a
 * note identically. It owns no data either: everything is backed by the notes plugin's tools
 * through the generic callTool API, so anything done here is equally reachable by asking the LLM
 * in chat.
 *
 * That split is why this file stays small — a view that both browsed and edited would duplicate
 * the editor and the fetch logic the Canvas panel already needs.
 *
 * @api-declaration
 *   NotesViewProps — apiKey (the active key, or null before one is chosen), selectedNoteId (the
 *     note picked/created/deleted in NotesBrowser, or null when nothing is selected), tabId (the
 *     owning tab, so an unsaved draft makes its close action ask), onChanged (tells the sidebar to
 *     re-fetch titles after a save), and onOpenCalendar (the navigation offered by the
 *     calendar-add toast's action).
 *   NotesView (default) — renders the empty-state prompt or NoteEditor for selectedNoteId; no
 *     other behaviour.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import NoteEditor from '../components/notes/NoteEditor';
import './NotesView.css';

interface NotesViewProps {
  apiKey: string | null;
  /** Which note to edit — picked (and created/deleted) in the sidebar's NotesBrowser. */
  selectedNoteId: string | null;
  /** The owning tab, so an unsaved draft makes the tab's close action ask first. */
  tabId?: string;
  /** Tells the sidebar to re-fetch titles after a save. */
  onChanged: () => void;
  /** Navigation offered by the calendar-add toast's action. */
  onOpenCalendar?: () => void;
}

// Detail/editor half of the notes master-detail split — browsing, search, create, and delete all
// live in the sidebar's NotesBrowser now. The actual title/content editor is NoteEditor
// (components/notes/), shared with Canvas's panel (ChatView's CanvasPanel) so both surfaces
// fetch/edit/save a note identically. Backed entirely by the notes plugin's tools via the generic
// callTool API, so anything done here is equally reachable by asking the LLM in chat.
export default function NotesView({ apiKey, selectedNoteId, tabId, onChanged, onOpenCalendar }: NotesViewProps) {
  if (!selectedNoteId) {
    return (
      <div className="notes-view">
        <div className="empty-state">Pick a note from the sidebar, or create a new one.</div>
      </div>
    );
  }

  return (
    <div className="notes-view">
      <NoteEditor
        apiKey={apiKey}
        noteId={selectedNoteId}
        tabId={tabId}
        onChanged={onChanged}
        onOpenCalendar={onOpenCalendar}
      />
    </div>
  );
}
