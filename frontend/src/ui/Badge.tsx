/**
 * @file frontend/src/ui/Badge.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared status/count pill
 * @description
 * Badge is the one small inline label the app uses to annotate a row it did not author: a priority,
 * a due date, "private", a read-only marker. It exists because those labels had drifted into three
 * separate per-view rules that disagreed on padding and colour while saying the same thing; this
 * file owns the shape, the tone palette, and the two emphasis switches, so a change to how a status
 * looks lands in one place.
 *
 * `pill` is the visual fork: the default is plain inline metadata that should recede into a
 * sentence, while `pill` is the outlined chip used where the badge must read as a discrete value
 * among several in a row (priority). `strong` only deepens the current tone — it is not a status of
 * its own and should not be used to invent one.
 *
 * It deliberately renders its children verbatim. It does not format a date, map a priority to a
 * colour, or decide whether a badge applies at all; that is the caller's domain knowledge, and
 * keeping it out is what lets the same primitive serve lists, calendar and documents. It is
 * stateless and owns no dismiss, hover or disclosure behaviour.
 *
 * Badge is a named export, alongside its props interface, like the other content primitives in
 * Text.tsx; callers still reach it through `ui/index.ts`, which re-exports the same name. That is
 * only an import-shape choice — nothing about the render depends on it.
 *
 * @api-declaration
 * Badge — named component. Props extend `ComponentPropsWithRef<'span'>` and add `tone?` ('muted'
 *   default; 'secondary' | 'danger' | 'success' select the colour family), `pill?` (outlined pill
 *   instead of plain inline meta text) and `strong?` (emphasised form of the chosen tone). Caller
 *   `className` is appended after the primitive's classes rather than replacing them, and every
 *   remaining prop and the ref are spread onto the <span>, so aria-* and title pass through intact.
 * BadgeProps — the exported props interface described above.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Badge.css';
import type { ComponentPropsWithRef } from 'react';

export interface BadgeProps extends ComponentPropsWithRef<'span'> {
  tone?: 'muted' | 'secondary' | 'danger' | 'success';
  /** Outlined pill shape (priority chips) rather than plain inline meta text. */
  pill?: boolean;
  strong?: boolean;
}

/** Small inline status chip / meta text (priority, due, private, read-only). */
export function Badge({
  tone = 'muted',
  pill = false,
  strong = false,
  className,
  children,
  ...rest
}: BadgeProps) {
  const classes = ['badge', `badge--${tone}`];
  if (pill) classes.push('badge--pill');
  if (strong) classes.push('badge--strong');
  if (className) classes.push(className);
  return (
    <span className={classes.join(' ')} {...rest}>
      {children}
    </span>
  );
}
