/**
 * @file frontend/src/ui/Layout.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the shared page and group layout primitives
 * @description
 * The shell primitives every tab builds its content out of: a centred reading column (`Page`), the
 * bottom-pinned "add new …" bar (`StickyForm`), and the heading/list pair that groups a day or a
 * list (`GroupHeading`, `GroupList`). Each exists because four to six views had written the same
 * recipe by hand; the copies drifted, so the app "centred itself" at a different width on almost
 * every tab and each form bar carried its own border and button padding.
 *
 * These components own only the shared shape: width, margins, sticky positioning, borders and the
 * modifier classes the two or three existing variants need. They do not own content, labels,
 * submit behaviour or any data — the view passes fields and items as children, and extra
 * attributes spread through to the underlying div/form/ul.
 *
 * `width` and `wrap` are deliberately small closed unions rather than free strings: they name the
 * handful of layouts the app actually uses, so a new page picks one instead of inventing a sixth
 * width. `Page` defaults to the 40rem reading column, and `'wide'` is for dense reporting tables
 * whose content needs more than a reading measure. `GroupHeading` can render as `h2` or `h3` but
 * remains a single heading recipe, and `tight` exists for the Calendar/Meal-Plan variant that pins
 * its bottom margin instead of inheriting the browser default.
 *
 * @api-declaration
 *   Page — props: div props plus `width?: 40 | 50 | 'wide'` (default 40). Renders the centred
 *     content column and forwards refs/attributes to its div.
 *   StickyForm — props: form props plus `wrap?: boolean` (default false). Renders the sticky
 *     bottom form bar; `wrap` lets its fields overflow onto a second row.
 *   GroupHeading — props: h2 props minus children, plus `as?: 'h2' | 'h3'` and `tight?: boolean`.
 *     Renders the heading above a group; `tight` pins the bottom margin.
 *   GroupList — props: ul props. Renders the list beneath a GroupHeading.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Layout.css';
import type { ComponentPropsWithRef, ReactNode } from 'react';

/** A centred content column. Owns the "readable width + footer breathing room" shell that Lists,
 *  Calendar, Meal Plans and Recipes were each re-declaring.
 *
 *  `wide` is for dense reporting surfaces (Usage, Email, Vision) whose tables need more than a
 *  reading column. Those views previously hardcoded 1180px / 1280px and their own padding, which is
 *  why the page "centred itself" at a different width on almost every tab. */
export function Page({
  width = 40,
  className,
  children,
  ...rest
}: ComponentPropsWithRef<'div'> & { width?: 40 | 50 | 'wide' }) {
  const classes = ['page', `page--${width}`];
  if (className) classes.push(className);
  return (
    <div className={classes.join(' ')} {...rest}>
      {children}
    </div>
  );
}

/** A bordered surface at one of the two panel tones the app already used. */
/** The bottom-pinned "add new …" form bar shared by Lists/Calendar/Meal Plans/Recipes/Import.
 *  Owns the sticky positioning, top border and create-button sizing; the view only supplies the
 *  fields. `wrap` is for the two views (Calendar, Meal Plans) whose fields can overflow the row. */
export function StickyForm({
  wrap = false,
  className,
  children,
  ...rest
}: ComponentPropsWithRef<'form'> & { wrap?: boolean }) {
  const classes = ['sticky-form'];
  if (wrap) classes.push('sticky-form--wrap');
  if (className) classes.push(className);
  return (
    <form className={classes.join(' ')} {...rest}>
      {children}
    </form>
  );
}

/** The heading above a day/list group. `tight` matches the Calendar/Meal-Plan variant, which pins
 *  its bottom margin instead of inheriting the browser default. */
export function GroupHeading({
  as: Tag = 'h2',
  tight = false,
  className,
  children,
  ...rest
}: Omit<ComponentPropsWithRef<'h2'>, 'children'> & {
  as?: 'h2' | 'h3';
  tight?: boolean;
  children?: ReactNode;
}) {
  const classes = ['group-heading'];
  if (tight) classes.push('group-heading--tight');
  if (className) classes.push(className);
  return (
    <Tag className={classes.join(' ')} {...rest}>
      {children}
    </Tag>
  );
}

/** The list under a GroupHeading. Modifiers cover the two margin treatments in use. */
export function GroupList({
  className,
  children,
  ...rest
}: ComponentPropsWithRef<'ul'>) {
  const classes = ['group-list'];
  if (className) classes.push(className);
  return (
    <ul className={classes.join(' ')} {...rest}>
      {children}
    </ul>
  );
}
