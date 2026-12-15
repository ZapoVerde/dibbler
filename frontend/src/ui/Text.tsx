/**
 * @file frontend/src/ui/Text.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared text, label, empty-state and status primitives
 * @description
 * The small type recipes that recur across views: the uppercase section label above a group
 * (`SectionLabel`), the centred "nothing here yet" placeholder (`EmptyState`), the inline
 * confirmation line such as "Saved." (`StatusText`), and the coloured calendar-source dot
 * (`SourceDot`). They exist because the label alone had five near-identical rules in different
 * files, which is how one screen's LIST SECTIONS ends up a different size from another's.
 *
 * Each primitive fixes only the typography, spacing and tone; the caller supplies the words and
 * chooses a size or tone from a closed union. Nothing here fetches, formats dates, or decides
 * whether an empty state should appear — that belongs to the view or its owner, and keeping it out
 * is what lets this file stay a rendering recipe rather than a second place where copy lives.
 *
 * `SectionLabel` renders a configurable element (`div`/`h2`/`h3`/`span`) so a heading keeps its
 * document semantics while looking like a label; `SourceDot` takes its colour as an inline style
 * because the colour is per calendar row rather than a theme token. Any other attributes spread
 * through to the underlying element.
 *
 * @api-declaration
 *   SectionLabel — props: div props minus children, plus `as?: 'div' | 'h2' | 'h3' | 'span'`
 *     (default div) and `size?: 'sm' | '2xs'` (default sm). Renders the uppercase section label.
 *   EmptyState — props: div props plus `small?: boolean` (default false). Renders the centred
 *     empty placeholder; `small` is the compact variant.
 *   StatusText — props: span props plus `tone?: 'success' | 'muted' | 'secondary'` (default
 *     muted). Renders small inline status/confirmation text.
 *   SourceDot — props: `color?: string`, `title?: string`. Renders a small dot coloured by the
 *     calendar source, with its name as the tooltip.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Text.css';
import type { ComponentPropsWithRef, ReactNode } from 'react';

/** The small uppercase section label (LIST SECTIONS, sidebar groups, Today) — previously five
 *  near-identical rules across the app. */
export function SectionLabel({
  as: Tag = 'div',
  size = 'sm',
  className,
  children,
  ...rest
}: Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  as?: 'div' | 'h2' | 'h3' | 'span';
  size?: 'sm' | '2xs';
  children?: ReactNode;
}) {
  const classes = ['section-label', `section-label--${size}`];
  if (className) classes.push(className);
  return (
    <Tag className={classes.join(' ')} {...rest}>
      {children}
    </Tag>
  );
}

/** The centred "nothing here yet" placeholder. */
export function EmptyState({
  small = false,
  className,
  children,
  ...rest
}: ComponentPropsWithRef<'div'> & { small?: boolean }) {
  const classes = ['empty-state'];
  if (small) classes.push('empty-state--small');
  if (className) classes.push(className);
  return (
    <div className={classes.join(' ')} {...rest}>
      {children}
    </div>
  );
}

/** Small inline status/confirmation text ("Saved."). */
export function StatusText({
  tone = 'muted',
  className,
  children,
  ...rest
}: ComponentPropsWithRef<'span'> & { tone?: 'success' | 'muted' | 'secondary' }) {
  const classes = ['status-text', `status-text--${tone}`];
  if (className) classes.push(className);
  return (
    <span className={classes.join(' ')} {...rest}>
      {children}
    </span>
  );
}

/** The coloured calendar-source dot. */
export function SourceDot({ color, title }: { color?: string; title?: string }) {
  return <span className="source-dot" style={color ? { backgroundColor: color } : undefined} title={title} />;
}
