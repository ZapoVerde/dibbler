/**
 * @file frontend/src/hooks/useTheme.ts
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — owns the theme, its localStorage key and the pre-paint contract
 * @description
 * The browser's display-theme preference and nothing more. It is local to the device rather than a
 * household orchestrator setting, so `localStorage` is its home instead of the database (see
 * principles.md §13); no other module may read or write the `bb_theme` key on its own.
 *
 * **System is a real state, not a fallback that is immediately overwritten.** A browser with no
 * stored key follows `prefers-color-scheme` live; the first explicit toggle writes the choice and
 * leaves system mode. The previous version wrote the OS-derived value on mount, so an install that
 * later changed its OS theme was stuck on the old one.
 *
 * The class goes on both `documentElement` and `body`: the tokens are scoped to `:root.dark`/
 * `body.dark`, while the chart and EPUB readers read the body class. `color-scheme` is set on the
 * root so native scrollbars/overscroll follow too, and the `theme-color` meta is kept in step for
 * mobile browser chrome.
 *
 * The first paint is handled before React by the inline bootstrap in `index.html`; this hook applies
 * the same state afterwards, so mounting never flashes the wrong theme.
 *
 * @api-declaration
 *   useTheme() — returns `{ theme, toggle }`: the current `'light' | 'dark'` theme and `toggle()`,
 *     which leaves system mode, flips the theme, and persists the explicit choice.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, localStorage, matchMedia, document class/meta writes)
 *     state_ownership: [the current theme, whether it follows the OS, and the persisted 'bb_theme']
 *     external_io:     [localStorage, window.matchMedia, document.documentElement/body, theme-color meta]
 */
import { useEffect, useState } from 'react';

const THEME_STORAGE_KEY = 'bb_theme';

type Theme = 'light' | 'dark';

function readStoredTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    // A private-mode or blocked storage must not stop the app from choosing a theme.
    return null;
  }
}

function systemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: Theme): void {
  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  document.body.classList.toggle('dark', isDark);
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';

  const canvas = getComputedStyle(document.body).getPropertyValue('--color-bg-canvas').trim();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', canvas || (isDark ? '#0e1015' : '#f6f7fb'));
}

// Local display preference only — not household orchestrator config, so localStorage is the
// right home for it rather than a DB-backed setting (principles.md §13).
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme() ?? systemTheme());
  const [followsSystem, setFollowsSystem] = useState(() => readStoredTheme() === null);

  useEffect(() => {
    applyTheme(theme);
    if (!followsSystem) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // The visual choice still applies for this session; only the persistence failed.
      }
    }
  }, [theme, followsSystem]);

  // While no explicit choice exists, follow the OS live rather than freezing the value seen at boot.
  useEffect(() => {
    if (!followsSystem) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setTheme(event.matches ? 'dark' : 'light');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [followsSystem]);

  const toggle = () => {
    setFollowsSystem(false);
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  };

  return { theme, toggle };
}
