/**
 * @file frontend/src/components/promptStacks/PromptStackContentField.tsx
 * @stamp 2026-10-28
 * @architectural-role Stateful Owner — prompt-stack custom content editor presentation
 * @description
 * Owns the content field's autosizing refs and full-screen dialog, never the draft text or save
 * state. A native modal gives focus containment, background inertness, and Escape handling; a
 * built-in stack remains selectable and expandable but read-only.
 *
 * @api-declaration PromptStackContentField — controlled custom-block text with optional full-screen save.
 * @contract
 *   assertions:
 *     purity:          impure (renders UI and measures/focuses DOM elements)
 *     state_ownership: [dialog visibility and textarea refs]
 *     external_io:     []
 */

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import './PromptStackContentField.css';

interface Props {
  label: string;
  value: string;
  readOnly?: boolean;
  onChange: (value: string) => void;
  onSave?: () => void;
  saving?: boolean;
  dirty?: boolean;
  saveError?: string | null;
}

const attrs = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, inputMode: 'text' } as const;

export function PromptStackContentField({
  label,
  value,
  readOnly = false,
  onChange,
  onSave,
  saving = false,
  dirty = false,
  saveError,
}: Props) {
  const id = useId();
  const inlineRef = useRef<HTMLTextAreaElement>(null);
  const fullRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const element = inlineRef.current;
    if (!element || (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content'))) {
      return;
    }
    function autosize() {
      element!.style.height = 'auto';
      element!.style.height = `${element!.scrollHeight + element!.offsetHeight - element!.clientHeight}px`;
    }
    autosize();
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth) return;
      width = element.clientWidth;
      autosize();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [value]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const dialog = dialogRef.current!;
    const trigger = expandRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    const inline = inlineRef.current;
    fullRef.current?.focus();
    if (inline) fullRef.current?.setSelectionRange(inline.selectionStart, inline.selectionEnd);
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      trigger?.focus({ preventScroll: true });
    };
  }, [expanded]);

  function close() {
    const full = fullRef.current;
    if (full) inlineRef.current?.setSelectionRange(full.selectionStart, full.selectionEnd);
    setExpanded(false);
  }

  function containTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), textarea');
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <div className="stack-content-field">
      <div className="stack-content-field-head">
        <label htmlFor={id}>{label}</label>
        <span className="stack-content-field-count">
          {value.length} chars{readOnly ? ' · Read only' : ''}
        </span>
        <button ref={expandRef} type="button" aria-label={`Expand ${label}`} onClick={() => setExpanded(true)}>
          ⤢ Expand
        </button>
      </div>
      <textarea
        id={id}
        ref={inlineRef}
        className="stack-content-field-inline"
        // This field already owns a full-screen editor with the stack's own Save/dirty contract;
        // the app-wide textarea sheet would stack a second one on top of it.
        data-no-textarea-sheet
        rows={4}
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
        {...attrs}
      />
      {expanded &&
        createPortal(
          <dialog
            ref={dialogRef}
            className="stack-content-dialog"
            aria-modal="true"
            aria-labelledby={`${id}-title`}
            onKeyDown={containTab}
            onCancel={(event) => {
              event.preventDefault();
              close();
            }}
          >
            <header className="stack-content-dialog-bar">
              <strong id={`${id}-title`}>
                {label}
                {readOnly ? ' (read only)' : ''}
              </strong>
              <span>{value.length} chars</span>
              <button type="button" onClick={close}>
                Done
              </button>
            </header>
            <textarea
              ref={fullRef}
              className="stack-content-dialog-textarea"
              aria-label={label}
              data-no-textarea-sheet
              value={value}
              readOnly={readOnly}
              onChange={(event) => onChange(event.target.value)}
              {...attrs}
            />
            {!readOnly && onSave && (
              <footer className="stack-content-dialog-bar stack-content-dialog-footer">
                {saveError && (
                  <p className="stack-content-dialog-error" role="alert">
                    {saveError}
                  </p>
                )}
                <span role="status">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span>
                <button type="button" disabled={!dirty || saving} onClick={onSave}>
                  {saving ? 'Saving…' : 'Save stack'}
                </button>
              </footer>
            )}
          </dialog>,
          document.body,
        )}
    </div>
  );
}
