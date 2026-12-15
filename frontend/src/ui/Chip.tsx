/**
 * @file frontend/src/ui/Chip.tsx
 * @stamp 2026-11-30
 * @architectural-role Pure Presentation — the one small toggle/tag chip
 * @description
 * Every filter chip, tag pill and day-toggle in the app was its own rule (`.pill`, `.tag-chip`,
 * `.email-chip`, `.vision-chip`, `Button variant="chip"`), four of them fully rounded and all of
 * them taller than the `sm` control they sat next to. Full rounding on a 1.75rem control reads as
 * an oversized capsule, which is what made the filters feel heavy. This owns the shape: `xs`
 * corners, the `--chip-height` ladder, and the states (resting / selected / excluded).
 *
 * `excluded` exists for a three-state filter — a tag you require, a tag you rule out, and a tag you
 * have not touched — where a two-state toggle can only ever say the first two by omission. It is a
 * colour and a border, not a second control: the chip stays one button that the caller cycles, and
 * the aria-pressed it reports is derived from which state it was given.
 *
 * A chip is a control, so it is a real <button>. Non-interactive tags (a recipe's tags) should use
 * the `static` prop, which renders a <span> so a screen reader does not announce a dead control.
 *
 * @api-declaration
 *   Chip — props: selected, excluded, static, className, plus any button/span attributes. `selected`
 *     and `excluded` are mutually exclusive; `excluded` wins when both are set, because "ruled out"
 *     is the more specific statement.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Chip.css';
import type { ButtonHTMLAttributes, HTMLAttributes } from 'react';

interface ChipBaseProps {
  /** On-state: indigo fill. Only meaningful for an interactive chip. */
  selected?: boolean;
  /** Ruled-out state of a three-way filter: a warning-tinted "not this". */
  excluded?: boolean;
  className?: string;
}

type ChipButtonProps = ChipBaseProps & ButtonHTMLAttributes<HTMLButtonElement> & { static?: false };
type ChipStaticProps = ChipBaseProps & HTMLAttributes<HTMLSpanElement> & { static: true };

export type ChipProps = ChipButtonProps | ChipStaticProps;

export default function Chip(props: ChipProps) {
  const { className, excluded = false, selected = false } = props;
  const classes = ['chip'];
  if (excluded) classes.push('is-excluded');
  else if (selected) classes.push('is-selected');
  if (className) classes.push(className);

  if (props.static) {
    const { static: _static, selected: _selected, excluded: _excluded, ...spanRest } = props as ChipStaticProps;
    return <span className={classes.join(' ')} {...spanRest} />;
  }

  const { static: _static, selected: _selected, excluded: _excluded, ...buttonRest } = props as ChipButtonProps;
  return <button type="button" className={classes.join(' ')} {...buttonRest} />;
}
