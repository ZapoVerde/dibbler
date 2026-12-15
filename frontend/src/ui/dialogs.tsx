/**
 * @file frontend/src/ui/dialogs.tsx
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — promise-shaped replacements for window.confirm/window.prompt
 * @description
 * The app used `window.confirm`/`window.prompt` in 19 places. A native dialog is drawn by the
 * browser, not by the app: it cannot follow the theme (a white sheet flashes over dark mode), it
 * cannot be styled, it reads "localhost:5173 says…", and on mobile it blocks the whole viewport.
 * The `Modal` primitive already existed; only the plumbing to call it from an event handler was
 * missing.
 *
 * This owns that plumbing and nothing else. A module-level slot holds at most one pending question
 * (two dialogs cannot be open at once, which is also true of the native ones), and `DialogHost`
 * renders it. Call sites stay plain async code:
 *
 *     if (!(await confirmDialog({ title: 'Delete "X"?', danger: true }))) return;
 *     const name = await promptDialog({ title: 'Name this stack', label: 'Name' });
 *     if (name === null) return;
 *
 * `promptDialog` resolves the trimmed text, or `null` on cancel — empty input is rejected in place
 * rather than resolving '' so callers keep their single `if (!name?.trim()) return` guard.
 *
 * @api-declaration
 *   confirmDialog(options) -> Promise<boolean>
 *   promptDialog(options)  -> Promise<string | null>
 *   DialogHost             — mount once (App.tsx); renders the pending question.
 *
 * @contract
 *   assertions:
 *     purity:          impure (module-level pending-question slot, React state)
 *     state_ownership: [the one pending dialog and its resolver]
 *     external_io:     [DOM focus]
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from './Modal';
import Button from './Button';
import { Input } from './Field';
import './dialogs.css';

type Pending =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

export interface ConfirmOptions {
  title: string;
  /** Optional supporting sentence under the title. */
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive: the confirm button is filled red and focused only via Tab, not by default. */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  /** Sentence under the title; use it for the consequence, not the instruction. */
  body?: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
}

let publish: ((pending: Pending | null) => void) | null = null;
/** The question currently on screen, so a second call can settle the first instead of leaking it. */
let current: Pending | null = null;

function show(pending: Pending): void {
  // Two dialogs cannot be open at once (also true of the native ones). If a second question is
  // raised while one is pending, the older one settles as "cancelled" — its caller's await would
  // otherwise never resolve, silently stalling whatever flow raised it.
  if (current) {
    if (current.kind === 'confirm') current.resolve(false);
    else current.resolve(null);
  }
  current = pending;
  publish?.(pending);
}

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    show({
      kind: 'confirm',
      options,
      resolve: (value) => {
        current = null;
        publish?.(null);
        resolve(value);
      },
    });
  });
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    show({
      kind: 'prompt',
      options,
      resolve: (value) => {
        current = null;
        publish?.(null);
        resolve(value);
      },
    });
  });
}

/** Mounted once. Renders whichever question is pending, or nothing at all. */
export function DialogHost(): ReactNode {
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    publish = setPending;
    return () => {
      publish = null;
    };
  }, []);

  // Escape is handled at the document level rather than on the panel: a destructive confirm
  // focuses Cancel inside the panel, but the answer must be dismissible from anywhere in the
  // dialog (including the backdrop), so a document listener is the reliable seam.
  useEffect(() => {
    if (!pending) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (pending.kind === 'confirm') pending.resolve(false);
      else pending.resolve(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [pending]);

  if (!pending) return null;
  if (pending.kind === 'confirm') return <ConfirmBody key={pending.options.title} pending={pending} />;
  return <PromptBody key={pending.options.title} pending={pending} />;
}

function ConfirmBody({ pending }: { pending: Extract<Pending, { kind: 'confirm' }> }) {
  const { options, resolve } = pending;
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // A destructive confirm focuses Cancel, so Enter cannot delete and focus still starts inside
    // the dialog; a neutral one focuses the action, because that is what the user asked for.
    (options.danger ? cancelRef : confirmRef).current?.focus();
  }, [options.danger]);

  return (
    <Modal className="dialog" onBackdropClick={() => resolve(false)}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title" className="dialog-title">
          {options.title}
        </h2>
        {options.body && <p className="dialog-body">{options.body}</p>}
        <div className="dialog-actions">
          <Button ref={cancelRef} variant="quiet" onClick={() => resolve(false)}>
            {options.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            ref={confirmRef}
            variant={options.danger ? 'danger' : 'primary'}
            onClick={() => resolve(true)}
          >
            {options.confirmLabel ?? (options.danger ? 'Delete' : 'Confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PromptBody({ pending }: { pending: Extract<Pending, { kind: 'prompt' }> }) {
  const { options, resolve } = pending;
  const [value, setValue] = useState(options.initialValue ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = value.trim();
  const valid = trimmed.length > 0;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <Modal className="dialog" onBackdropClick={() => resolve(null)}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) resolve(trimmed);
        }}
      >
        <h2 id="dialog-title" className="dialog-title">
          {options.title}
        </h2>
        {options.body && <p className="dialog-body">{options.body}</p>}
        <label className="dialog-label">
          {options.label}
          <Input
            ref={inputRef}
            value={value}
            placeholder={options.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <div className="dialog-actions">
          <Button type="button" variant="quiet" onClick={() => resolve(null)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!valid}>
            {options.confirmLabel ?? 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
