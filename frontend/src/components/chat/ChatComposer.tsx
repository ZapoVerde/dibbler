/**
 * @file frontend/src/components/chat/ChatComposer.tsx
 * @stamp 2026-10-22
 * @architectural-role Stateful Owner — sole owner of the composer's draft text and its auto-growing
 * textarea; dumb about what sending means
 * @description
 * The chat input textarea, extracted from ChatView so a keystroke re-renders only the composer
 * instead of the whole message list. The draft is local state here; ChatView reads and clears it
 * through the imperative ChatComposerHandle, and subscribes only to the one reactive fact it needs
 * — whether the trimmed draft is empty — which flips at most twice per typing burst rather than
 * once per character.
 *
 * Enter sends on desktop (>=768px, no Shift); Shift+Enter and all mobile Enter behavior stay the
 * textarea's default newline. The height grows with the content up to the design system's ceiling
 * (max-height in ChatView.css) and only then scrolls internally — the growth policy itself is
 * `hooks/useAutoGrowTextarea.ts`, shared with the message editor rather than re-implemented here.
 * The composer opts out of the app-wide multi-line text sheet (`data-no-textarea-sheet`): it is
 * already the send surface, so a second full-screen editor with Save semantics would be a different
 * contract.
 *
 * This module owns no chat state: it never sends, never knows a chat id, and never touches staging
 * or the turn lifecycle. It does forward two input affordances that are not text — a clipboard
 * paste and a file drag — as raw `File` lists, because the textarea is where the user's attention
 * is and routing them through the paperclip instead is the reason pasted screenshots used to be
 * silently dropped by the browser. What an image *means* is still ChatView's decision.
 *
 * @api-declaration
 * ChatComposer (default export, forwardRef) — props: disabled, onSend, onEmptyChange, autoFocus,
 *   onPasteFiles, onDropFiles.
 * ChatComposerHandle — getValue(): untrimmed draft; clear(): reset to ''; restore(value): replace
 *   the draft (used by a caller that rejects a send after the fact).
 *
 * @contract
 *   assertions:
 *     purity:          impure (owns React state and reads layout)
 *     state_ownership: [composer draft text for this mounted ChatView, drag-hover affordance]
 *     external_io:     [DOM layout measurement, clipboard and drag events]
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useAutoGrowTextarea } from '../../hooks/useAutoGrowTextarea';

export interface ChatComposerHandle {
  /** Current draft text, untrimmed — send() trims at the call site. */
  getValue(): string;
  /** Reset the draft to ''. */
  clear(): void;
  /** Replace the draft with rejected input. */
  restore(value: string): void;
}

/** The composer's ceiling if ChatView.css ever loses its `max-height`: the eight-line shape the
 *  composer had before the shared hook, so the growth still reads the same. */
function composerFallbackCeiling(element: HTMLTextAreaElement): number {
  const style = window.getComputedStyle(element);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const verticalPadding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  return (Number.isFinite(lineHeight) ? lineHeight * 8 : 160) + verticalPadding;
}

interface ChatComposerProps {  /** Set while the caller wants typing held back (e.g. a Stop is being handed to the server). */
  disabled?: boolean;
  /** Called on desktop Enter (>=768px, no Shift). */
  onSend: () => void;
  /** Called only when the trimmed-empty boolean flips — never per keystroke. */
  onEmptyChange?: (isEmpty: boolean) => void;
  autoFocus?: boolean;
  /** Files found on the clipboard during a paste (a copied screenshot, a copied image file). The
   *  composer does not interpret them; ChatView's existing attach path splits images from other
   *  files and decides what each becomes. */
  onPasteFiles?: (files: File[]) => void;
  /** Files dropped onto the composer. Same contract as onPasteFiles. */
  onDropFiles?: (files: File[]) => void;
}

const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  { disabled = false, onSend, onEmptyChange, autoFocus = false, onPasteFiles, onDropFiles },
  ref,
) {
  const [draft, setDraft] = useState('');
  // Drag affordance only — the files themselves are handed straight to ChatView on drop.
  const [dragging, setDragging] = useState(false);
  // Mirror for the imperative handle: send() can fire from Enter, the form's submit, or the Send
  // button, and a ref read is immune to stale-closure ordering at every event boundary.
  const draftRef = useRef('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // The one reactive signal ChatView gets: the Send/Resend/Stop disabled state.
  const isEmpty = draft.trim().length === 0;
  useEffect(() => {
    onEmptyChange?.(isEmpty);
  }, [isEmpty, onEmptyChange]);

  // The ceiling lives in ChatView.css (max-height on this textarea) so the design system owns the
  // number; the line-based fallback keeps the same seven-full-lines-plus-a-clipped-eighth shape if
  // that declaration goes missing. The shared hook owns the growth itself.
  useAutoGrowTextarea(textareaRef, draft, { fallbackCeiling: composerFallbackCeiling });

  useImperativeHandle(
    ref,
    () => ({
      getValue: () => draftRef.current,
      clear: () => {
        draftRef.current = '';
        setDraft('');
      },
      restore: (value: string) => {
        draftRef.current = value;
        setDraft(value);
      },
    }),
    [],
  );

  return (
    <textarea
      ref={textareaRef}
      className={`chat-composer${dragging ? ' chat-composer-dragging' : ''}`}
      // The composer is already the send surface and Enter sends from it: a second full-screen
      // editor with Save semantics would be a different contract. It grows on its own instead
      // (useLayoutEffect above), so the app-wide textarea sheet opts out here.
      data-no-textarea-sheet
      value={draft}
      onChange={(e) => {
        draftRef.current = e.target.value;
        setDraft(e.target.value);
      }}
      onKeyDown={(e) => {
        // Enter during IME composition is the composition's, not ours.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.innerWidth >= 768) {
          e.preventDefault();
          onSend();
        }
      }}
      onPaste={(e) => {
        // Only act when the clipboard actually carries files (a copied screenshot, a copied image
        // file). Ordinary text paste must stay the browser's own — preventDefault here would eat it.
        const files = Array.from(e.clipboardData?.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        onPasteFiles?.(files);
      }}
      onDragOver={(e) => {
        // preventDefault is what marks the element a valid drop target; without it the browser
        // navigates away to the dropped file, which is the classic data-loss version of this bug.
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer?.files.length) return;
        e.preventDefault();
        setDragging(false);
        onDropFiles?.(Array.from(e.dataTransfer.files));
      }}
      placeholder="Message Dibbler…"
      rows={1}
      autoFocus={autoFocus}
      disabled={disabled}
    />
  );
});

export default ChatComposer;
