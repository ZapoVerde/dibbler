// Proves every text-entry control is 16px, so iOS Safari does not zoom the viewport on focus.
//
// Why this exists: iOS zooms when a focused <input>, <textarea> or <select> computes below 16 CSS
// px, and the zoom usually survives the blur. The app's control ladder is deliberately smaller
// (14.8px for `--font-size-md`), so a bare `font-size: var(--font-size-md)` on a field is a mobile
// bug even though it looks fine on a desktop. Buttons and labels are not text-entry controls and
// must keep their own sizes.
//
// This is a source guard, not a browser test: it reads the TSX to learn which class names sit on a
// control, then fails any CSS block that targets one of those classes (or input/select/textarea/
// .field directly) and sets a font-size below 1rem. That catches the tail — the one dense view that
// overrides the shared field rule — which no base-rule assertion would.
//
// Run: node frontend/scripts/verify-field-text-size.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const REPO = new URL('../..', import.meta.url).pathname;
const SOURCE_DIRS = [
  join(REPO, 'frontend/src'),
  join(REPO, 'plugins'),
  join(REPO, 'plugins-ext'),
];

function walk(dir, extension) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const path = join(dir, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) out.push(...walk(path, extension));
    else if (path.endsWith(extension)) out.push(path);
  }
  return out;
}

const files = SOURCE_DIRS.flatMap((dir) => {
  try {
    return walk(dir, '.css').concat(walk(dir, '.tsx'));
  } catch {
    return [];
  }
});

const cssFiles = files.filter((file) => file.endsWith('.css'));
const tsxFiles = files.filter((file) => file.endsWith('.tsx'));

// --- the class names that actually sit on a text-entry control -------------------------------
// A selector is a text control if it names the element or one of these classes. Collecting the
// classes from the TSX is what lets a class-only rule such as `.seqta-paste { font-size: ... }` be
// caught without a hand-maintained list that would rot.
const controlClasses = new Set(['field']);
function addTokens(text) {
  for (const token of text.split(/\s+/)) {
    if (/^[A-Za-z_][\w-]*$/.test(token)) controlClasses.add(token);
  }
}
for (const file of tsxFiles) {
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/<(input|select|textarea|Input|Select|Textarea)\b([\s\S]*?)(?:\/>|>)/g)) {
    const attrs = match[2];
    for (const className of attrs.matchAll(/className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g)) {
      const direct = className[1] ?? className[2];
      if (direct !== undefined) {
        addTokens(direct);
        continue;
      }
      const expression = className[3] ?? '';
      for (const literal of expression.matchAll(/["'`]([^"'`]*)["'`]/g)) addTokens(literal[1]);
    }
  }
}

// --- one pass over the CSS, keeping the selector stack --------------------------------------
const REM = {
  '--font-size-2xs': 0.7,
  '--font-size-xs': 0.775,
  '--font-size-sm': 0.85,
  '--font-size-md': 0.925,
  '--font-size-base': 1,
  '--font-size-lg': 1.125,
  '--font-size-xl': 1.4,
  '--font-size-2xl': 1.75,
};

function belowSixteen(value) {
  if (/\binherit\b|\b1em\b|\b16px\b|\b1rem\b/.test(value)) return false;
  if (/\bmax\(\s*(16px|1rem)/.test(value)) return false;
  const variable = value.match(/var\((--font-size-[\w-]+)/);
  if (variable) {
    const rem = REM[variable[1]];
    return rem !== undefined && rem < 1;
  }
  const rem = value.match(/([\d.]+)rem/);
  if (rem) return Number(rem[1]) < 1;
  const px = value.match(/([\d.]+)px/);
  if (px) return Number(px[1]) < 16;
  return false;
}

function selectorIsTextControl(selector) {
  if (/(?:^|[\s,>+~])(?:input|select|textarea|\.field)(?=$|[\s,.:\[])/.test(selector)) return true;
  for (const token of controlClasses) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\.${escaped}(?![\\w-])`).test(selector)) return true;
  }
  return false;
}

const failures = [];

for (const file of cssFiles) {
  const source = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const lines = source.split('\n');

  const stack = []; // { selector, atRule }
  let pendingSelector = '';

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.length === 0) continue;

    if (line.includes('{')) {
      const before = line.slice(0, line.indexOf('{')).trim();
      if (before.startsWith('@')) {
        stack.push({ selector: before, atRule: true });
      } else {
        stack.push({ selector: `${pendingSelector} ${before}`.trim(), atRule: false });
        pendingSelector = '';
      }
      continue;
    }

    if (line.includes('}')) {
      stack.pop();
      continue;
    }

    if (!line.includes(':')) {
      // A selector continued from the previous line, e.g. `.a,` / `.b {`.
      pendingSelector = `${pendingSelector} ${line}`.trim();
      continue;
    }

    const font = line.match(/^(font-size|font):\s*([^;]+);/);
    if (!font) continue;

    const current = [...stack].reverse().find((frame) => !frame.atRule);
    if (!current) continue;
    if (!selectorIsTextControl(current.selector)) continue;

    // `font: inherit` carries no size and inherits the body's 16px, so it is quiet. A `font:`
    // shorthand with an explicit size is treated like `font-size` — the size is the first length.
    const value = font[2].trim();
    const isShorthand = font[1] === 'font' && !/\binherit\b/.test(value);
    if (isShorthand) {
      const size = value.match(/([\d.]+)(rem|px)/);
      if (!size) continue;
      const pixels = size[2] === 'rem' ? Number(size[1]) * 16 : Number(size[1]);
      if (pixels >= 16) continue;
      failures.push(`${relative(REPO, file)}:${index + 1} — ${current.selector} -> font: ${value}`);
      continue;
    }
    if (!belowSixteen(value)) continue;

    failures.push(`${relative(REPO, file)}:${index + 1} — ${current.selector} -> ${value}`);
  }

  // A `font:` shorthand with no explicit size on a text control inherits whatever its parent has,
  // which the source cannot prove is 16. The five editors that use `font: inherit` state the size
  // alongside it; this catches a sixth that forgets.
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim();
    if (!selectorIsTextControl(selector)) continue;
    if (!/\bfont\s*:/.test(match[2])) continue;
    if (/font-size\s*:/.test(match[2])) continue;
    failures.push(`${relative(REPO, file)} — ${selector} -> font shorthand with no explicit font-size`);
  }
}

// --- the base declarations themselves ---------------------------------------------------------
function read(relativePath) {
  return readFileSync(join(REPO, relativePath), 'utf8');
}

const fieldCss = read('frontend/src/ui/Field.css');
const appCss = read('frontend/src/App.css');
const tokensCss = read('frontend/src/theme/tokens.css');

const assertions = [
  [
    /\.field\s*\{[^}]*font-size:\s*var\(--font-size-base\)/.test(fieldCss),
    'the shared .field primitive is 16px',
  ],
  [
    /input:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\),\s*select\s*\{[^}]*font-size:\s*var\(--font-size-base\)/.test(appCss),
    'bare inputs and selects are 16px',
  ],
  [
    /textarea\s*\{[^}]*font-size:\s*var\(--font-size-base\)/.test(appCss),
    'bare textareas are 16px',
  ],
  [
    /--font-size-base:\s*1rem/.test(tokensCss),
    '--font-size-base is the 16px rung',
  ],
  [
    /--font-size-md:\s*0\.925rem/.test(tokensCss),
    '--font-size-md is unchanged, so buttons and labels keep their size',
  ],
];

let failed = false;
for (const [condition, message] of assertions) {
  if (condition) {
    console.log(`ok: ${message}`);
  } else {
    console.error(`FAIL: ${message}`);
    failed = true;
  }
}

if (failures.length > 0) {
  console.error('\nFAIL: these text-entry selectors compute below 16px, so iOS will zoom on focus:');
  for (const failure of failures) console.error(`  ${failure}`);
  failed = true;
} else {
  console.log('ok: no text-entry selector sets a font-size below 16px');
}

if (failed) {
  console.error('\nfield text size verification FAILED');
  process.exit(1);
}
console.log('\nfield text size verification passed');
