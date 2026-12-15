/**
 * @file frontend/src/ui/Icon.tsx
 * @stamp 2026-11-05
 * @architectural-role Pure Presentation — the app's one icon set
 * @description
 * The navigation menu was built on emoji (📋 🍳 🍽 📝 🌱 📅 📄 🧩 ✉️ 👁️ 🎓 📊 ⚙). Emoji are drawn by
 * the OS font, so they arrive at different weights, colours and optical sizes on every platform and
 * ignore `currentColor` entirely — the one screen where the typographic system visibly stopped.
 *
 * These are inline SVGs on a 24-unit grid with `stroke="currentColor"`, so an icon inherits the
 * colour of the text it sits beside and needs no per-theme variant: the same accent/muted colour
 * that styles the label styles the glyph. Nothing here is decorative-only — every glyph carries the
 * same meaning as the word next to it, so the whole set is `aria-hidden` and the label is the
 * accessible name.
 *
 * @api-declaration
 *   IconName — the closed set of glyphs (a missing name is a type error, not a blank square).
 *   Icon — props: name, size (rem, default 1.15rem), className.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import './Icon.css';

export type IconName =
  | 'list'
  | 'checklist'
  | 'clock'
  | 'basket'
  | 'pot'
  | 'calendarDays'
  | 'note'
  | 'calendar'
  | 'sprout'
  | 'cap'
  | 'document'
  | 'book'
  | 'bookmark'
  | 'headphones'
  | 'stack'
  | 'mail'
  | 'eye'
  | 'download'
  | 'chart'
  | 'gear'
  | 'chevronRight'
  | 'chevronDown'
  | 'close'
  | 'copy'
  | 'edit'
  | 'fork'
  | 'trash'
  | 'chevronLeft'
  | 'refresh'
  | 'plus'
  | 'menu'
  | 'chat'
  | 'cubes'
  | 'expand';

// 24×24, stroke-based, drawn to read at 16–18px. Kept as path data rather than an icon font so a
// new glyph is one entry here and nothing else.
const PATHS: Record<IconName, string> = {
  list: 'M8 6h12M8 12h12M8 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  checklist: 'M4 5h5v5H4V5Zm1.7 2.5 1 1 1.9-2M4 14h5v5H4v-5Zm1.7 2.5 1 1 1.9-2M13 7.5h7M13 16.5h7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5.5l3.5 2',
  basket: 'M4 9h16l-1.5 10.5a1 1 0 0 1-1 .85h-11a1 1 0 0 1-1-.85L4 9Zm4 0 4-5 4 5M9.5 13v3.5M14.5 13v3.5',
  pot: 'M4 10h16v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6Zm-2 0h2m16 0h2M7 6.5c0-1 1-1.5 1-2.5M12 6.5c0-1 1-1.5 1-2.5M17 6.5c0-1 1-1.5 1-2.5',
  calendarDays: 'M4 6h16v14H4V6Zm0 5h16M8 3v4m8-4v4M8 15h2m4 0h2',
  note: 'M6 3h9l4 4v14H6V3Zm9 0v4h4M9 12h7M9 16h5',
  calendar: 'M4 6h16v14H4V6Zm0 5h16M8 3v4m8-4v4',
  sprout: 'M12 21v-8m0 0C12 9 9 6 4 6c0 5 3 7 8 7Zm0 0c0-4 3-7 8-7 0 5-3 7-8 7Z',
  cap: 'M2 9l10-4 10 4-10 4L2 9Zm4 3v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5',
  document: 'M6 3h8l4 4v14H6V3Zm8 0v4h4M9 13h6M9 17h4',
  book: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5v-13Zm0 13A2.5 2.5 0 0 1 6.5 16H20M8 7h8M8 11h6',
  bookmark: 'M6 3h12v18l-6-4.5L6 21V3Z',
  headphones: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1v-5Zm16 0h-3v6h2a1 1 0 0 0 1-1v-5Z',
  stack: 'M12 3l9 4.5-9 4.5-9-4.5L12 3Zm9 9-9 4.5L3 12m18 4.5L12 21l-9-4.5',
  mail: 'M3 6h18v12H3V6Zm0 .5 9 6.5 9-6.5',
  eye: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  download: 'M12 3v11m0 0 4-4m-4 4-4-4M4 17v3h16v-3',
  chart: 'M4 20V4m0 16h16M8 16v-5m4 5V8m4 8v-3',
  gear: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  chevronRight: 'M9 5l7 7-7 7',
  chevronLeft: 'M15 5l-7 7 7 7',
  chevronDown: 'M5 9l7 7 7-7',
  close: 'M6 6l12 12M18 6L6 18',
  copy: 'M9 9h10v12H9V9Zm-4 6H3V3h12v2',
  edit: 'M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Zm9.5-12.5 3 3',
  fork: 'M6 4v9a4 4 0 0 0 4 4h8m-4-4 4 4-4 4M6 4l-2 2m2-2 2 2',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v6m4-6v6',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  chat: 'M4 5h16v11H8l-4 3V5Z',
  // The Extensions glyph: two stacked blocks, read as "components" without needing an icon font.
  cubes: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3Zm8 4.5-8 4.5-8-4.5M12 12v9',
  // The long-text expander: opposite corners with the diagonals, the usual "full screen" read.
  expand: 'M3 3h4.5M3 3v4.5M3 3l6 6M21 21h-4.5M21 21v-4.5M21 21l-6-6',
};

interface IconProps {
  name: IconName;
  /** Rendered size in rem. Defaults to the menu's 1.15rem. */
  size?: number;
  className?: string;
}

export default function Icon({ name, size = 1.15, className }: IconProps) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={`${size}rem`}
      height={`${size}rem`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
