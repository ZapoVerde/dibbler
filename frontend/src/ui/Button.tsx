/**
 * @file frontend/src/ui/Button.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared button primitive
 * @description
 * Button is the single styled <button> in the app. Before it, App.css owned the base button shape
 * and each view re-declared the create/primary/icon variants beside it, so the same "amber create"
 * action could differ by a few pixels from screen to screen. This owns the base shape, the variant
 * palette and the size ladder; a view keeps only the spacing that places the button in its row
 * (see ui/README.md), which is why there is no margin or width-position API here.
 *
 * The variants are semantics, not one-off colours: `danger` means destructive, `create` is the
 * app's record-creating action, `icon` is the borderless glyph control. `active` is a
 * presentation-only on-state supplied by the caller — a toggle's truth lives with whoever owns the
 * toggle, not here — and `size` selects a rung of the shared control ladder rather than page
 * layout.
 *
 * The one non-obvious rule is `type`: it is passed straight through untouched. A bare <button>
 * inside a form defaults to submit, and existing views rely on that, so the primitive must not
 * quietly impose type="button"; a caller that wants a non-submitting button says so explicitly.
 *
 * It is a default export, matching the other control primitives in this folder (Chip, Icon);
 * `ui/index.ts` re-exports it under the name Button. Callers should import through that barrel, not
 * this file, so the import shape stays consistent.
 *
 * @api-declaration
 * Button (default) — props extend `ComponentPropsWithRef<'button'>` and add `variant?`
 *   (ButtonVariant; 'default' when omitted, otherwise adds `btn--<variant>`), `size?` ('md'
 *   default; 'sm' | 'lg' add `btn--<size>`) and `active?` (adds `is-active` for a toggle/chip).
 *   Caller `className` is appended, and all remaining props — including `type` — plus the ref are
 *   spread onto the <button>.
 * ButtonProps — the exported props interface described above.
 * ButtonVariant — exported union of the colour/shape variants ('default', 'primary', 'create',
 *   'outline-create', 'danger', 'icon', 'icon-danger', 'quiet', 'chip').
 * ButtonSize — exported union 'sm' | 'md' | 'lg'.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Button.css';
import type { ComponentPropsWithRef } from 'react';

/** Color/shape semantics only — see ui/README.md. */
export type ButtonVariant =
  | 'default'
  | 'primary'
  | 'create'
  | 'outline-create'
  | 'danger'
  | 'icon'
  | 'icon-danger'
  | 'quiet'
  | 'chip';

/** The shared control ladder (tokens.css): sm for controls nested in a row of data, md for a normal
 *  control, lg for a standalone primary action and the 44px touch target. */
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** On-state for a toggle/chip (amber fill, or indigo for a chip). */
  active?: boolean;
}

/** The single styled button primitive. Owns the base shape every bare <button> used to get from
 *  App.css, plus the small set of variants that were previously re-declared per view.
 *
 *  `type` is intentionally passed through untouched: a bare <button> inside a form defaults to
 *  submit, and views rely on that, so the primitive must not silently change it. */
export default function Button({
  variant = 'default',
  size = 'md',
  active = false,
  className,
  ...rest
}: ButtonProps) {
  const classes = ['btn'];
  if (variant !== 'default') classes.push(`btn--${variant}`);
  if (size !== 'md') classes.push(`btn--${size}`);
  if (active) classes.push('is-active');
  if (className) classes.push(className);
  return <button className={classes.join(' ')} {...rest} />;
}