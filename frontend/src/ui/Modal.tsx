/**
 * @file frontend/src/ui/Modal.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared modal shell
 * @description
 * The centred dialog chrome used by every modal: a full-screen scrim (`.modal-overlay`) around a
 * bordered panel (`.modal`). It exists so the overlay and panel styles are declared once instead of
 * each modal re-inventing them with slightly different values.
 *
 * Dismissal by backdrop is opt-in. The overlay's onClick is whatever `onBackdropClick` the caller
 * passed — omit it and clicking outside does nothing. The panel stops click propagation, so a click
 * inside the dialog never reaches the overlay and never dismisses it.
 *
 * This is a shell only: it renders inline (no portal), sets no dialog role and traps no focus, and
 * has no Escape-key handler. Anything beyond positioning the panel is the caller's responsibility.
 *
 * @api-declaration
 *   ModalProps — props: children (panel contents), onBackdropClick? (overlay click handler;
 *     omitting it disables backdrop dismissal), className? (appended to the panel's class).
 *   Modal(props: ModalProps) — renders the overlay and panel around children.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Modal.css';
import type { ReactNode } from 'react';

export interface ModalProps {
  /** Rendered inside the panel. */
  children: ReactNode;
  /** Click handler for the dimmed backdrop, if the modal is dismissible that way. */
  onBackdropClick?: () => void;
  className?: string;
}

/** Centred dialog: a full-screen scrim plus a bordered panel. Owns the overlay/scrim + panel
 *  chrome that were previously re-declared (with drifted values) per modal. */
export function Modal({ children, onBackdropClick, className }: ModalProps) {
  return (
    <div className="modal-overlay" onClick={onBackdropClick}>
      <div className={className ? `modal ${className}` : 'modal'} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
