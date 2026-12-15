/**
 * @file frontend/src/ui/Field.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared input and select primitives
 * @description
 * The two form controls every screen should use instead of a bare <input> or <select>. Each only
 * merges the shared `field` class with any caller-supplied class and spreads every other prop onto
 * the element, so the base shape, colours and focus ring live in Field.css in one place rather than
 * being re-declared (and slowly drifting) per form.
 *
 * It deliberately renders no wrapper, no label, no error or helper text, and no validation state.
 * Those are layout and domain decisions that belong to the form around the control; adding them
 * here would force one structure on every caller.
 *
 * Refs are not handled explicitly: ComponentPropsWithRef includes `ref` and the rest props are
 * spread onto the element, which is why focusing an Input from a caller keeps working unchanged.
 *
 * @api-declaration
 *   Input(props: ComponentPropsWithRef<'input'>) — styled <input>; always carries the `field` class,
 *     with the caller's className appended after it.
 *   Select(props: ComponentPropsWithRef<'select'>) — the same contract for <select>.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Field.css';
import type { ComponentPropsWithRef } from 'react';

/** The single styled text input. Owns the base shape/colors/focus ring every bare <input> used to
 *  get from App.css, so a future change (an invalid state, an inset shadow) lands in one file.
 *  Refs pass straight through, so callers that focus an input keep working unchanged. */
export function Input({ className, ...rest }: ComponentPropsWithRef<'input'>) {
  return <input className={className ? `field ${className}` : 'field'} {...rest} />;
}

/** Dropdown sibling of Input. */
export function Select({ className, ...rest }: ComponentPropsWithRef<'select'>) {
  return <select className={className ? `field ${className}` : 'field'} {...rest} />;
}
