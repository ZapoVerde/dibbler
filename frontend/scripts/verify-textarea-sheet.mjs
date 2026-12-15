// Proves the multi-line text contract: one app-wide full-screen editor, mounted once, that every
// textarea gets for free unless it opts out.
//
// Why this is a source check rather than a browser test: the properties that matter are structural
// and invisible to a type-check. A sheet that is not mounted paints nothing; a Save that assigns the
// value directly leaves React's controlled field stale; a touch policy that lives in one stylesheet
// instead of the layer loses to the twenty `resize: vertical` declarations in the views; an expander
// that is not clamped to the visual viewport disappears under the on-screen keyboard. All of those
// are readable in the source, and a missing check is how they come back.
//
// Run: node frontend/scripts/verify-textarea-sheet.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const REPO = new URL('../..', import.meta.url).pathname;
const read = (path) => readFileSync(join(REPO, path), 'utf8');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** Every .tsx under frontend/src and both plugin roots, so a new surface — including a drop-in
 *  checkout linked into plugins-ext — is covered without a list to rot. */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const path = join(dir, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) out.push(...walk(path));
    else if (path.endsWith('.tsx')) out.push(path);
  }
  return out;
}

const sheet = read('frontend/src/ui/TextareaSheet.tsx');
const controls = read('frontend/src/ui/controls.css');
const layerIndex = read('frontend/src/ui/index.ts');
const app = read('frontend/src/App.tsx');
const tokens = read('frontend/src/theme/tokens.css');
const growHook = read('frontend/src/hooks/useAutoGrowTextarea.ts');
const chatCss = read('frontend/src/views/ChatView.css');
const composer = read('frontend/src/components/chat/ChatComposer.tsx');
const messageRow = read('frontend/src/components/chat/ChatMessageRow.tsx');
const uiReadme = read('frontend/src/ui/README.md');

// --- 1. one host, mounted by the app shell — no view has to opt in --------------------------
assert(
  layerIndex.includes("export { default as TextareaSheet } from './TextareaSheet'"),
  'the layer barrel exports TextareaSheet, so the surface is named in one place',
);
const appUiImports = /import\s*\{[^}]*\bTextareaSheet\b[^}]*\}\s*from\s*'\.\/ui'/.test(app);
assert(
  appUiImports && app.split('<TextareaSheet />').length - 1 === 1,
  'the app shell mounts the shared sheet exactly once',
);
assert(
  app.includes("import './ui/controls.css'"),
  'the layer imports controls.css with the other primitives, before App.css and every view',
);
assert(
  sheet.includes("document.addEventListener('focusin'") && sheet.includes("document.addEventListener('focusout'"),
  'the sheet follows focus at the document, so no view wraps or clones its textareas',
);
assert(
  sheet.includes("node instanceof HTMLTextAreaElement") && sheet.includes('!node.closest('),
  'eligibility is decided from the focused element and its opt-out, not from a registry',
);

// --- 2. opt-out is the only per-field work -------------------------------------------------
const tsxFiles = [
  ...walk(join(REPO, 'frontend/src')),
  ...walk(join(REPO, 'plugins')),
  ...(statSync(join(REPO, 'plugins-ext'), { throwIfNoEntry: false }) ? walk(join(REPO, 'plugins-ext')) : []),
];
const optOuts = tsxFiles.filter((file) => readFileSync(file, 'utf8').includes('data-no-textarea-sheet'));
const optOutNames = optOuts.map((file) => relative(REPO, file)).sort();
assert(
  optOutNames.length > 0,
  'the fields that already own an editor opt out by name, rather than being special-cased in the sheet',
);
assert(
  composer.includes('data-no-textarea-sheet'),
  'the chat composer opts out: it is the send surface and grows on its own',
);
assert(
  read('frontend/src/components/promptStacks/PromptStackContentField.tsx').includes('data-no-textarea-sheet'),
  'the prompt-stack editor opts out: it already has a full-screen dialog with a Save contract',
);

// --- 3. Save is one write-back, through React's value tracker ------------------------------
assert(
  sheet.includes('Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype') &&
    sheet.includes('NATIVE_VALUE_SETTER.call(current.target, value)') &&
    sheet.includes("new Event('input', { bubbles: true })"),
  'Save writes the draft back through the native setter, so the controlled field updates',
);
assert(
  sheet.includes('function cancel()') &&
    sheet.includes('function commit()') &&
    sheet.includes("if (current.readOnly || !current.target.isConnected) return;"),
  'Cancel discards the draft and a read-only field is never written to',
);
assert(
  sheet.includes("event.key === 'Escape'") && sheet.includes('cancel();'),
  'Escape discards the draft rather than committing it',
);
assert(
  sheet.includes('restoreRef.current = { target: current.target, start, end }') &&
    sheet.includes('target.setSelectionRange('),
  'closing returns focus and the caret to the field it came from',
);

// --- 4. the sheet survives the on-screen keyboard ------------------------------------------
assert(
  sheet.includes('window.visualViewport') && sheet.includes('setSheetHeight(fullBleed.matches ? viewport.height : null)'),
  'the sheet body follows the visual viewport, so the footer stays above the keyboard on a phone',
);
assert(
  sheet.includes('document.body.style.overflow =') && sheet.includes("document.body.style.overflow = previous"),
  'the page behind the sheet cannot scroll while it is open',
);
assert(
  /\.ui-textarea-sheet-footer \{[^}]*position: sticky[^}]*bottom: 0/.test(controls),
  'Save sits in a footer pinned to the bottom of the sheet',
);
assert(
  /\.ui-textarea-sheet-input \{[^}]*font-size: var\(--font-size-base\)/.test(controls),
  'the sheet edits at 16px, so iOS does not zoom the viewport',
);
assert(
  /--z-sheet:/.test(tokens) && /\.ui-textarea-sheet-overlay \{[^}]*z-index: var\(--z-sheet\)/.test(controls),
  'the sheet is on its own z rung above a modal, because a field inside a dialog can open it',
);

// --- 5. the expander: thumb-sized, anchored, and reachable through a keyboard resize --------
assert(
  /@media \(pointer: coarse\) \{\s*textarea \{\s*resize: none !important;/.test(controls),
  'touch removes the native resize grip centrally, in the layer, over every view that restates it',
);
assert(
  /\.ui-textarea-expander \{[^}]*width: var\(--tap-target-min\)[^}]*height: var\(--tap-target-min\)/.test(controls),
  'the expander meets the 44px tap target where the grip used to be',
);
assert(/--tap-target-min: 2\.75rem;/.test(tokens), 'the token layer owns the 44px floor');
assert(
  /@media \(pointer: fine\) \{\s*\.ui-textarea-expander \{/.test(controls),
  'desktop keeps its denser expander',
);
assert(
  sheet.includes('rect.bottom') && sheet.includes('rect.right'),
  'the expander is anchored to the field’s bottom-right corner',
);
assert(
  sheet.includes('viewport?.offsetTop') && sheet.includes('viewBottom - 4') && sheet.includes('Math.min(Math.max('),
  'the expander clamps into the visual viewport instead of vanishing under the keyboard',
);
assert(
  sheet.includes('document.activeElement') && sheet.includes('if (active === current) return current;'),
  'a focusout is only trusted once the DOM settles, so a keyboard animation cannot dismiss the control',
);
assert(
  sheet.includes("input.addEventListener('input'") && sheet.includes('TYPING_IDLE_MS'),
  'the expander steps aside while typing and returns at the first pause',
);
assert(
  /\.ui-textarea-expander\.is-quiet \{[^}]*opacity: 0;[^}]*pointer-events: none/.test(controls),
  'the typing state hides the control without unmounting it, so the anchor never moves mid-keystroke',
);

// --- 6. the growth policy is shared, and the message editor actually uses it -----------------
assert(
  composer.includes('useAutoGrowTextarea') && messageRow.includes('useAutoGrowTextarea'),
  'the composer and the message editor share one growth policy instead of two implementations',
);
assert(
  !composer.includes('textareaMaxHeightRef'),
  'the composer no longer carries its own copy of the measurement',
);
assert(
  growHook.includes('field-sizing') && growHook.includes('contentHeight <= element.clientHeight'),
  'the hook defers to native field-sizing and never collapses a box that is already at its ceiling',
);
assert(
  messageRow.includes('rows={3}') && messageRow.includes('ref={editRef}'),
  'the message editor keeps a compact resting size and grows from there',
);

// --- 7. the reported phone bug: the edit form takes the bubble's full width ------------------
assert(
  !/\.message-edit \{[^}]*min-width: 16rem/.test(chatCss),
  'the 16rem floor that squeezed the editor on a phone is gone',
);
assert(
  /@media \(max-width: 768px\) \{[\s\S]*\.chat-bubble\.editing \{[^}]*align-self: stretch;[\s\S]*max-width: none;/.test(
    chatCss,
  ),
  'on a phone the edited bubble stretches to the history width instead of shrink-wrapping',
);
assert(
  /\.chat-bubble\.editing \.message-edit textarea \{[^}]*width: 100%/.test(chatCss),
  'the editor field fills that width',
);

// --- 8. the layer documents what it owns ---------------------------------------------------
assert(
  /TextareaSheet/.test(uiReadme) && /multi-line|textarea/i.test(uiReadme),
  'ui/README names the long-text surface among the primitives',
);

if (process.exitCode) {
  console.error('\ntextarea sheet verification FAILED');
  process.exit(1);
}
console.log('\ntextarea sheet verification passed');
