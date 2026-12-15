/**
 * @file frontend/src/hooks/useWideMenuLayout.ts
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — owns whether the app menu renders as a desktop flyout or a phone sheet
 * @description
 * Subscribes to `matchMedia('(min-width: 769px)')` — the complement of the house breakpoint
 * (`max-width: 768px`) used throughout App.css — and reports which of the menu's two shapes should
 * render. The two shapes are the same component tree, not two parallel markups: only the surface
 * (floating card vs. full-width sheet) and the group expansion behaviour differ.
 *
 * Owning the subscription here keeps the split honest: one media source feeds one decision, so the
 * CSS breakpoint and the behaviour can never disagree about which layout is live. The initial value
 * is read synchronously so the first paint matches the viewport; where `matchMedia` is unavailable
 * (an SSR harness), it reports false — the phone sheet is the safe default.
 *
 * @api-declaration
 *   useWideMenuLayout() — true at >= 769px, false at <= 768px; re-renders on viewport change.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads and subscribes to window.matchMedia)
 *     state_ownership: [the menu's wide-layout boolean]
 *     external_io:     [window.matchMedia]
 */
import { useEffect, useState } from 'react';

export const WIDE_MENU_QUERY = '(min-width: 769px)';

function matchesWide(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(WIDE_MENU_QUERY).matches
  );
}

export function useWideMenuLayout(): boolean {
  const [wide, setWide] = useState<boolean>(matchesWide);

  useEffect(() => {
    const query = window.matchMedia(WIDE_MENU_QUERY);
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches);
    setWide(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return wide;
}
