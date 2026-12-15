/**
 * @file frontend/src/components/PinnedNotesDrawer.tsx
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — loads pinned notes and opens one in the shared NoteEditor
 * @description
 * Tier 2 of the Landing Deck: a collapsed "N pinned notes" summary that expands to a list on click
 * and opens the chosen note in `NoteEditor` in place. It reads notes with `state = 'pinned'` and
 * nothing else; the drawer's expanded/open-note flags are display state, and note mutation is
 * delegated to `NoteEditor`, which calls back so the list refreshes after a title edit or unpin.
 *
 * It reuses `NoteEditor` directly rather than the Canvas mechanism because the landing state has no
 * chat session for a canvas note to attach to. Every failure is swallowed into an empty list — a
 * best-effort widget disappears rather than showing an error, matching TodayAgenda.
 *
 * @api-declaration
 * PinnedNotesDrawer — default export; prop `apiKey`. Renders the pinned-notes disclosure, or null
 * when there are none or the fetch has not produced a non-empty list.
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: []
 *     external_io:     [POST /v1/tools/get_notes]
 */
import { useEffect, useState } from 'react';
import { callTool } from '../api/client';
import type { NoteSummary } from '../api/types';
import NoteEditor from './notes/NoteEditor';
import './PinnedNotesDrawer.css';

interface PinnedNotesDrawerProps {
  apiKey: string | null;
}

// Tier 2 of the Landing Deck (docs/spec.md §5's addition): pinned notes (notes.state = 'pinned',
// db/migrations/0024_action_dates_priority.sql), collapsed to a summary header by default,
// expanding on click. Opening a note reuses NoteEditor directly rather than the Canvas mechanism
// the spec entry originally described — the landing state has no chat session yet (Canvas is a
// chat_sessions.canvas_note_id column), and NoteEditor is already the shared component built
// specifically so any surface can read/edit a note identically (components/notes/NoteEditor.tsx's
// own docstring), so reusing it here needed no new machinery at all. Renders nothing if there are
// no pinned notes — same "never block the picker, just disappear" spirit as TodayAgenda.
export default function PinnedNotesDrawer({ apiKey }: PinnedNotesDrawerProps) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);

  function reload() {
    callTool<NoteSummary[]>('get_notes', { state: 'pinned' }, apiKey)
      .then(setNotes)
      .catch(() => setNotes([])); // best-effort widget — a failed fetch just hides the drawer
  }

  useEffect(reload, [apiKey]);

  if (!notes || notes.length === 0) return null;

  return (
    <div className="pinned-notes-drawer">
      <button type="button" className="pinned-notes-toggle" onClick={() => setExpanded((e) => !e)}>
        {expanded ? '▾' : '▸'} {notes.length} pinned note{notes.length === 1 ? '' : 's'}
      </button>
      {expanded && (
        <div className="pinned-notes-body">
          <ul className="pinned-notes-list">
            {notes.map((note) => (
              <li key={note.noteId}>
                <button
                  type="button"
                  className={openNoteId === note.noteId ? 'active' : ''}
                  onClick={() => setOpenNoteId(openNoteId === note.noteId ? null : note.noteId)}
                >
                  {note.title}
                </button>
              </li>
            ))}
          </ul>
          {openNoteId && (
            <div className="pinned-notes-editor">
              <NoteEditor
                apiKey={apiKey}
                noteId={openNoteId}
                onChanged={() => {
                  reload(); // a title edit or an unpin should update the list/summary right away
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
