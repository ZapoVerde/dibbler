// Proves the theming contract the audit established: every colour token has a dark value, every
// audited text/status pair clears AA on every surface it can sit on, the pre-paint bootstrap exists,
// and the native controls are styled.
//
// Why this exists: the theme is a token layer, not per-component overrides. A missing dark value
// (the `--color-surface` alias) or a token tuned only for the canvas (faint on the active row) is
// invisible on the screen that uses it and invisible to a type-check. This is the check that makes
// those failures visible at build time.
//
// Run: node frontend/scripts/verify-theme.mjs

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const REPO = new URL('../..', import.meta.url).pathname;
const read = (relative) => readFileSync(join(REPO, relative), 'utf8');

/** A package file, from whichever root holds it. Email is a drop-in, so `plugins/` is not a given. */
const readPackage = (id, relative) => {
  for (const root of ['plugins', 'plugins-ext']) {
    const path = join(REPO, root, id, relative);
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  return null;
};

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function blockAt(text, start) {
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return '';
}

function vars(text) {
  const out = {};
  for (const match of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[match[1]] = match[2].trim();
  return out;
}

function rgb(value) {
  const hex = value.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

function luminance(color) {
  const channel = (value) => {
    const unit = value / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
}

function contrast(foreground, background) {
  const first = rgb(foreground);
  const second = rgb(background);
  if (!first || !second) return null;
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const tokens = read('frontend/src/theme/tokens.css');
const light = vars(blockAt(tokens, tokens.indexOf(':root {')));
const darkSelector = tokens.search(/:root\.dark,\s*body\.dark\s*\{/);
const dark = darkSelector >= 0 ? vars(blockAt(tokens, darkSelector)) : {};

// --- 1. every colour token has a dark value ------------------------------------------------
const missing = Object.keys(light).filter(
  (name) => (name.startsWith('--color-') || name.startsWith('--chart-')) && !(name in dark),
);
assert(missing.length === 0, `every colour token has a dark value${missing.length ? `: missing ${missing.join(', ')}` : ''}`);
assert(darkSelector >= 0, 'the dark token block is scoped to :root.dark as well as body.dark');

// --- 2. contrast: text and status roles on every surface they can sit on -------------------
const THEMES = { light, dark };
const SURFACES = [
  '--color-bg-canvas',
  '--color-bg-surface',
  '--color-bg-panel',
  '--color-hover-surface',
  '--color-active-surface',
];
const TEXT = [
  '--color-text-primary',
  '--color-text-secondary',
  '--color-text-muted',
  '--color-text-faint',
  '--color-success',
  '--color-warning',
  '--color-danger',
  '--color-accent',
  '--color-secondary',
  '--color-tertiary',
];

let contrastFailures = 0;
for (const [themeName, values] of Object.entries(THEMES)) {
  for (const foreground of TEXT) {
    for (const background of SURFACES) {
      const ratio = contrast(values[foreground] ?? '', values[background] ?? '');
      if (ratio === null) {
        console.error(`FAIL: ${themeName}: ${foreground} on ${background} is not a resolvable colour`);
        contrastFailures += 1;
      } else if (ratio < 4.5) {
        console.error(`FAIL: ${themeName}: ${foreground} on ${background} is ${ratio.toFixed(2)} (<4.5)`);
        contrastFailures += 1;
      }
    }
  }
}
assert(contrastFailures === 0, 'every text/status pair clears 4.5:1 on every surface');

// The filled-control and bubble pairs are independent of the surface ladder.
const PAIRS = [
  ['light', '--color-accent-contrast', '--color-accent'],
  ['light', '--color-danger-contrast', '--color-danger'],
  ['light', '--color-secondary-contrast', '--color-secondary'],
  ['light', '--color-tertiary-contrast', '--color-tertiary'],
  ['dark', '--color-accent-contrast', '--color-accent'],
  ['dark', '--color-danger-contrast', '--color-danger'],
  ['dark', '--color-secondary-contrast', '--color-secondary'],
  ['dark', '--color-tertiary-contrast', '--color-tertiary'],
  ['light', '--color-accent', '--color-accent-subtle'],
  ['dark', '--color-accent', '--color-accent-subtle'],
  ['light', '--color-bubble-user-text', '--color-bubble-user-bg'],
  ['light', '--color-bubble-assistant-text', '--color-bubble-assistant-bg'],
  ['dark', '--color-bubble-user-text', '--color-bubble-user-bg'],
  ['dark', '--color-bubble-assistant-text', '--color-bubble-assistant-bg'],
  ['light', '--color-danger-on-dark', '--color-bubble-user-bg'],
  ['dark', '--color-danger-on-dark', '--color-bubble-user-bg'],
  ['light', '--color-danger', '--color-danger-bg'],
  ['dark', '--color-danger', '--color-danger-bg'],
];

let pairFailures = 0;
for (const [themeName, foreground, background] of PAIRS) {
  const ratio = contrast(THEMES[themeName][foreground] ?? '', THEMES[themeName][background] ?? '');
  if (ratio === null || ratio < 4.5) {
    console.error(`FAIL: ${themeName}: ${foreground} on ${background} is ${ratio === null ? 'unresolvable' : ratio.toFixed(2)}`);
    pairFailures += 1;
  }
}
assert(pairFailures === 0, 'filled controls, bubbles and danger-on-dark clear 4.5:1');

// --- 3. pre-paint theme boot ---------------------------------------------------------------
const index = read('frontend/index.html');
const boot = read('frontend/public/assets/theme-boot.js');
const hook = read('frontend/src/hooks/useTheme.ts');
const app = read('frontend/src/App.css');

assert(/name="theme-color"/.test(index), 'index.html declares a theme-color meta');
assert(
  /<script src="\/assets\/theme-boot\.js"><\/script>/.test(index),
  'index.html loads the bootstrap from a file, so script-src self is enough',
);
assert(
  !/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/.test(index),
  'no inline script blocks remain in index.html (the CSP blocks them)',
);
assert(/bb_theme/.test(boot) && /prefers-color-scheme/.test(boot), 'the bootstrap reads the stored and OS themes');
assert(/documentElement\.classList\.toggle\('dark'/.test(boot), 'the bootstrap sets the dark class on the root before paint');
assert(/body\.classList\.toggle\('dark'/.test(boot), 'and on the body, before the app renders');
assert(/html\.dark\s*\{[^}]*background/.test(index), 'the pre-bundle style paints the dark canvas');

assert(/document\.documentElement\.classList\.toggle\('dark'/.test(hook), 'useTheme sets the class on the root');
assert(/document\.body\.classList\.toggle\('dark'/.test(hook), 'and on the body');
assert(/matchMedia\('\(prefers-color-scheme: dark\)'\)/.test(hook), 'useTheme follows the OS while no explicit choice exists');
assert(/followsSystem/.test(hook) && /setFollowsSystem\(false\)/.test(hook), 'an explicit toggle leaves system mode');
assert(/localStorage\.setItem\(THEME_STORAGE_KEY, theme\)/.test(hook), 'the explicit choice is persisted');

assert(/:root\.dark[\s\S]{0,80}color-scheme:\s*dark/.test(app), 'the root gets color-scheme:dark, not only the body');
assert(/html\s*\{[^}]*background-color:\s*var\(--color-bg-canvas\)/.test(app), 'the root carries the canvas background for overscroll');
assert(/::placeholder/.test(app), 'placeholders are token-styled');
assert(/-webkit-autofill/.test(app), 'autofill is token-styled');

// --- 4. the tidies that are easy to regress ------------------------------------------------
const sidebar = read('frontend/src/components/sidebar/Sidebar.css');
const email = readPackage('email', 'ui/EmailView.css');
const connections = read('frontend/src/components/settings/ConnectionsPanel.css');

assert(!sidebar.includes('--font-weight-normal'), 'the dead --font-weight-normal reference is gone');
if (email) {
  assert(!email.includes('rgba(231, 165, 88'), 'the email needs chip no longer carries a hardcoded orange');
  assert(email.includes('var(--color-warning)'), 'the email needs chip follows the warning token');
} else {
  console.log('skip: the Email package is not linked here, so its stylesheet is not checked');
}
assert(!connections.includes('#b42318'), 'the ConnectionsPanel no longer carries a light-only danger fallback');

if (process.exitCode) {
  console.error('\ntheme verification FAILED');
  process.exit(1);
}
console.log('\ntheme verification passed');
