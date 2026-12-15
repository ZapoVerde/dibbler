/**
 * @file frontend/src/components/sidebar/NotesBrowser.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — owns the sidebar's note list and search text
 * @description
 * The sidebar's note browser: a debounced search field, a "+ New" button, and the list of note
 * titles with the selected note highlighted and per-row delete. Selecting a note is delegated to
 * onSelect; creating one creates an empty note and selects it; deleting the selected note also calls
 * onDeselect. This module does not edit a note's content or title — NotesView does that and bumps
 * refreshKey when a save changes a title, which is what re-runs the list fetch.
 *
 * Search is debounced by 300ms through a timer held in a ref, so typing issues one get_notes call
 * rather than one per keystroke. A failed fetch sets the error banner but leaves the previously
 * loaded notes in place; unlike newNote/removeNote, reload does not clear an older error first.
 *
 * @api-declaration
 * default export NotesBrowser({ apiKey, selectedNoteId, onSelect, onDeselect, refreshKey }) — lists notes, debounces search, creates and deletes
 *
 * @contract
 *   assertions:
 *     purity:          impure (holds React state and calls the /v1 tools API)
 *     state_ownership: [note list, search text, error]
 *     external_io:     [/v1/tools/get_notes, /v1/tools/create_note, /v1/tools/delete_note]
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '../../api/client';
import type { CreateNoteResult, DeleteNoteResult, NoteSummary } from '../../api/types';
import { Button } from '../../ui';

interface NotesBrowserProps {
  apiKey: string | null;
  selectedNoteId: string | null;
  onSelect: (id: string) => void;
  onDeselect: () => void;
  /** Bumped by NotesView after a save that changed a title. */
  refreshKey: number;
}

export default function NotesBrowser({ apiKey, selectedNoteId, onSelect, onDeselect, refreshKey }: NotesBrowserProps) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const searchTimer = useRef<number | null>(null);

  async function reload(searchText?: string) {
    try {
      setNotes(await callTool<NoteSummary[]>('get_notes', { search: searchText || undefined }, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load notes');
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // The debounce timer outlives typing, so a pending search must not fire after unmount (and its
  // reload would set state on a gone component). A separate unmount effect rather than a cleanup
  // on the reload effect above: that one re-runs whenever refreshKey changes, and clearing a
  // pending search on every title save would silently drop what was just typed.
  useEffect(
    () => () => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    },
    [],
  );

  function onSearchChange(text: string) {
    setSearch(text);
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => reload(text), 300);
  }

  async function newNote() {
    setError(null);
    try {
      const created = await callTool<CreateNoteResult>('create_note', { content: '' }, apiKey);
      onSelect(created.noteId);
      await reload(search);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to create note');
    }
  }

  async function removeNote(noteId: string) {
    setError(null);
    try {
      await callTool<DeleteNoteResult>('delete_note', { note_id: noteId }, apiKey);
      if (selectedNoteId === noteId) onDeselect();
      await reload(search);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete note');
    }
  }

  return (
    <div className="sidebar-browser">
      {error && <div className="error-banner">{error}</div>}
      <div className="sidebar-actions">
        <input
          className="sidebar-search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search notes…"
        />
        <Button variant="outline-create" size="sm" title="New note" onClick={newNote}>
          + New
        </Button>
      </div>
      <div className="sidebar-list">
        {notes.map((note) => (
          <div
            key={note.noteId}
            className={`sidebar-row${note.noteId === selectedNoteId ? ' active' : ''}`}
            onClick={() => onSelect(note.noteId)}
          >
            <span className="sidebar-row-title">{note.title}</span>
            <button
              className="sidebar-row-delete"
              title="Delete note"
              onClick={(e) => {
                e.stopPropagation();
                removeNote(note.noteId);
              }}
            >
              &times;
            </button>
          </div>
        ))}
        {notes.length === 0 && <div className="empty-state small">No notes yet.</div>}
      </div>
    </div>
  );
}
