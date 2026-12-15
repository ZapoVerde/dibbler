/**
 * @file frontend/src/components/notes/NoteEditor.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — owns the title/content draft, dirty/saving flags, and save/convert status
 * @description
 * The one title/content editor for an existing note, shared by NotesView and by Canvas's panel
 * (ChatView via CanvasPanel) so both get the same fetch/edit/save behavior instead of a second
 * copy of it. It owns the draft being edited, whether that draft is dirty or saving, and the
 * transient status of its own actions: loading not-found, saved, and converted-to-document. The
 * calendar-add outcome goes to the app's toast layer instead, because it outlives the button. It
 * does not own the note list, the conversation, or the server record; `get_note` is the canonical
 * source, fetched fresh on mount and whenever the note id changes.
 *
 * Every dirty or saving draft is registered under its tab (hooks/useTabWork) so closing that tab
 * asks first, and the tab strip marks it. In the Chat canvas that registration sits beside the
 * composer's own, and lib/tabWork aggregates the two rather than letting one hide the other.
 *
 * A caller-supplied `refreshToken` re-fetches the note but is deliberately ignored while the draft
 * is dirty, so an in-progress local edit is never clobbered by the LLM having touched the note
 * again. Saving a note past `NOTE_TO_DOC_CHAR_THRESHOLD` offers promotion to a document; promotion
 * writes the document first and then deletes the note, leaving the content in exactly one place.
 * Note state and reminder metadata apply immediately rather than waiting for Save, because they
 * are metadata about the note rather than edits to its content. `addToCalendar` promotes the
 * reminder to a linked, idempotent calendar event in one direction only — the reminder stays the
 * source of truth and is never kept in sync afterward. Date-input projection is pure and lives in
 * `noteEditorModel.ts`.
 *
 * @api-declaration
 *   Default export NoteEditor({ apiKey, noteId, tabId?, refreshToken?, onChanged?, onContentChange?,
 *     onOpenCalendar? }) — loads and edits one note. `tabId` registers the draft with the tab's
 *     close guard; `refreshToken` re-fetches unless dirty; `onChanged` tells a caller to refresh
 *     anything that shows the title; `onContentChange` reports the live content so a caller can
 *     mirror it without owning a copy; `onOpenCalendar` supplies the action on the calendar toast.
 *     Renders the editor, a "no longer exists" state, or a "saved as a document" state.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state for the draft and its transient statuses, and calls the tool API)
 *     state_ownership: [the open note's title/content draft, its dirty and saving flags, saved/notFound/converted status, reminderAt, note state, and current error]
 *     external_io:     [POST /v1/tools/get_note, update_note, save_document, delete_note and create_calendar_event via api/client's callTool; the tab-work registry; window.setTimeout]
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '../../api/client';
import type {
  CreateCalendarEventResult,
  DeleteNoteResult,
  NoteDetailResult,
  NoteState,
  SaveDocumentResult,
} from '../../api/types';

import { StatusText, confirmDialog, showToast } from '../../ui';
import { useTabWork } from '../../hooks/useTabWork';
import { toDateInputValue } from './noteEditorModel';

// Mirrors plugins/documents/src/chunkDocument.ts's CHUNK_CHAR_CAP (~750 tokens at the same
// ~4-chars/token heuristic, no tokenizer dependency anywhere in this repo) — past this size a
// note's single whole-note embedding stops meaningfully representing its content, while a
// document gets chunked per-section. That's the actual point a table (one row, one embedding)
// becomes the wrong shape, not an arbitrary word count.
const NOTE_TO_DOC_CHAR_THRESHOLD = 3000;

interface NoteEditorProps {
  apiKey: string | null;
  noteId: string;
  /** The tab that owns this editor, so an unsaved draft makes the tab's close action ask first.
   *  Undefined where the editor is not inside a tab (a bare harness): the guard simply no-ops. */
  tabId?: string;
  /** Bumped by a caller (Canvas's panel, after each chat turn) to trigger a re-fetch — skipped
   *  while the user has unsaved local edits (dirty) so an in-progress edit is never clobbered by
   *  the LLM having moved on to touch the note again. NotesView doesn't pass this at all; a plain
   *  note-id change there is enough of a trigger on its own. */
  refreshToken?: number;
  /** Tells the caller to re-fetch anything that shows this note's title (a sidebar list). */
  onChanged?: () => void;
  /** Fires with the current content on every load/edit — lets a caller (Canvas's panel, for its
   *  copy-to-clipboard button) read the live text without owning a second copy of it. */
  onContentChange?: (content: string) => void;
  /** Optional navigation offered by the calendar toast's action. Omitted in the Chat canvas. */
  onOpenCalendar?: () => void;
}

// The actual title/content editor, extracted out of NotesView so Canvas's panel (ChatView, via
// CanvasPanel.tsx) can reuse the exact same fetch/edit/save behavior instead of a second copy of
// it. get_note is the canonical source (principles.md §1) — always fetched fresh on mount/id
// change, never trusted from anything the caller might already have in hand.
export default function NoteEditor({ apiKey, noteId, tabId, refreshToken, onChanged, onContentChange, onOpenCalendar }: NoteEditorProps) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [state, setStateValue] = useState<NoteState>('active');
  const [reminderAt, setReminderAt] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [converted, setConverted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // An in-flight save counts as unsaved work, so closing the tab mid-request asks instead of
  // dropping the write. Saving a note registers under this tab alongside Chat's composer draft
  // when the editor is the Canvas panel, which the registry aggregates.
  useTabWork(tabId, dirty, saving);

  function load() {
    setError(null);
    callTool<NoteDetailResult>('get_note', { note_id: noteId }, apiKey)
      .then((detail) => {
        if (!detail.found) {
          setNotFound(true);
          return;
        }
        setNotFound(false);
        setTitle(detail.title);
        setContent(detail.content);
        setStateValue(detail.state);
        setReminderAt(detail.reminderAt);
        setDirty(false);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'failed to load note'));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId]);

  useEffect(() => {
    if (refreshToken === undefined) return;
    if (dirtyRef.current) return; // don't clobber an unsaved local edit
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  useEffect(() => {
    onContentChange?.(content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  async function save() {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      if (content.length > NOTE_TO_DOC_CHAR_THRESHOLD) {
        const saveAsDoc = await confirmDialog({
          title: 'This note is getting long',
          body: 'Save it as a document instead, for better search quality? The note is removed once the document is written.',
          confirmLabel: 'Save as document',
          cancelLabel: 'Save as note',
        });
        if (saveAsDoc) {
          await saveAsDocument();
          return;
        }
      }
      await callTool<NoteDetailResult>('update_note', { note_id: noteId, title, content }, apiKey);
      setDirty(false);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save note');
    } finally {
      setSaving(false);
    }
  }

  // Promotion, not a duplicate: once the document save succeeds, the note is deleted so the
  // content lives in exactly one place — same one-copy-of-the-truth reasoning as every other
  // canonical-record decision in this app, just crossing from Postgres-canonical (notes) to
  // git-canonical (documents) instead of staying within one table.
  async function saveAsDocument() {
    try {
      await callTool<SaveDocumentResult>(
        'save_document',
        { title: title.trim() || 'Untitled note', content_markdown: content },
        apiKey,
      );
      await callTool<DeleteNoteResult>('delete_note', { note_id: noteId }, apiKey);
      setDirty(false); // the note is gone; nothing is left to discard
      setConverted(true);
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save as a document');
    }
  }

  // state/reminder changes apply immediately (not gated behind the Save button above) — they're
  // metadata about the note, not edits to its content, same "explicit action, applied right away"
  // shape complete_list_item/togglePin-style controls use elsewhere in this app.
  async function setState(next: NoteState) {
    setError(null);
    try {
      await callTool<NoteDetailResult>('update_note', { note_id: noteId, state: next }, apiKey);
      setStateValue(next);
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update note');
    }
  }

  async function setReminder(value: string) {
    setError(null);
    try {
      await callTool<NoteDetailResult>('update_note', { note_id: noteId, reminder_at: value || null }, apiKey);
      setReminderAt(value || null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to update reminder');
    }
  }

  // Promotes the reminder to a real calendar event, linked back to this note (defaults to
  // visibility='private' via create_calendar_event's own linked-event default — see
  // db/migrations/0025_calendar_links_visibility.sql). One-directional: this note's reminderAt
  // stays the source of truth and is never kept in sync with the event created here afterward.
  // create_calendar_event is idempotent for a linked create (createCalendarEventTool.ts) — a
  // second click reuses the existing event (created: false) rather than duplicating it.
  async function addToCalendar() {
    if (!reminderAt) return;
    setError(null);
    try {
      const result = await callTool<CreateCalendarEventResult>(
        'create_calendar_event',
        { title, start_time: reminderAt, end_time: reminderAt, linked_note_id: noteId },
        apiKey,
      );
      showToast({
        tone: result.created ? 'success' : 'info',
        message: result.created ? 'Added to calendar' : 'Already on the calendar',
        detail: result.created ? title.trim() || undefined : 'Nothing was duplicated.',
        action:
          result.created && onOpenCalendar
            ? { label: 'Open calendar', onClick: onOpenCalendar }
            : undefined,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to add to calendar');
    }
  }

  if (notFound) {
    return (
      <div className="note-editor">
        <div className="empty-state">This note no longer exists.</div>
      </div>
    );
  }

  if (converted) {
    return (
      <div className="note-editor">
        <div className="empty-state">Saved as a document — find it in Documents. This note has been removed.</div>
      </div>
    );
  }

  return (
    <div className="note-editor">
      {error && <div className="error-banner">{error}</div>}
      <div className="note-editor-meta">
        <button
          type="button"
          className={state === 'pinned' ? 'active' : ''}
          onClick={() => setState(state === 'pinned' ? 'active' : 'pinned')}
        >
          {state === 'pinned' ? '★ Pinned' : '☆ Pin'}
        </button>
        <button
          type="button"
          className={state === 'archived' ? 'active' : ''}
          onClick={() => setState(state === 'archived' ? 'active' : 'archived')}
        >
          {state === 'archived' ? 'Unarchive' : 'Archive'}
        </button>
        <label className="note-reminder">
          Remind me
          <input type="date" value={toDateInputValue(reminderAt)} onChange={(e) => setReminder(e.target.value)} />
        </label>
        {reminderAt && (
          <button type="button" onClick={addToCalendar}>
            📅 Add to calendar
          </button>
        )}
      </div>
      <input
        className="note-title-input"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setDirty(true);
        }}
        placeholder="Title"
      />
      <textarea
        className="note-content-input"
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          setDirty(true);
        }}
        rows={16}
        placeholder="Write a note…"
      />
      <div className="note-editor-actions">
        <button onClick={save} disabled={saving}>
          Save
        </button>
        {saved && <StatusText tone="success">Saved.</StatusText>}
      </div>
    </div>
  );
}
