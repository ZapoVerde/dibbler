// Proves the chat-backdrop contract: a closed catalogue of data, a token-derived palette, a
// non-interactive theme-aware layer, and a preference that never reaches a model or an image
// provider.
//
// Why this is a source check rather than a browser test: the properties that matter here are
// structural. An id with no palette rule paints nothing; a layer without `pointer-events: none`
// eats clicks; a scrim that is not the canvas token stops following the theme; a backdrop that
// calls `generate_image` turns decoration into an autonomous provider call. All of those are
// visible in the source, and a missing check is how they come back.
//
// Run: node frontend/scripts/verify-chat-backdrop.mjs

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FRONTEND = new URL('..', import.meta.url).pathname;
const read = (relative) => readFileSync(join(FRONTEND, relative), 'utf8');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const catalog = read('src/theme/backdrops.ts');
const palette = read('src/theme/backdrops.css');
const layer = read('src/views/chat/ChatBackdrop.css');
const backdrop = read('src/views/chat/ChatBackdrop.tsx');
const picker = read('src/views/chat/ChatSettingsBackground.tsx');
const hook = read('src/hooks/useChatBackdrop.ts');
const chatView = read('src/views/ChatView.tsx');
const chatSettings = read('src/views/chat/ChatSettings.tsx');

// --- 1. one closed catalogue, and one palette per id ----------------------------------------
const ids = [...catalog.matchAll(/id:\s*'([a-z0-9-]+)'/g)].map((match) => match[1]);
assert(ids.length >= 4, 'the catalogue offers a real choice of backdrops');
assert(new Set(ids).size === ids.length, 'every catalogue id is unique');

for (const id of ids) {
  const rule = palette.match(new RegExp(`\\.chat-backdrop--${id}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  assert(rule !== '', `theme/backdrops.css defines ${id}`);
  assert(
    ['--bd-a', '--bd-b', '--bd-c'].every((name) => rule.includes(name)),
    `${id} supplies all three palette tints`,
  );
}
assert(/var\(--color-/.test(palette), 'the palette derives its colours from theme tokens');
assert(
  !/#[0-9a-fA-F]{3,8}/.test(palette),
  'the palette carries no hard-coded colour literal',
);

// --- 2. the layer is decoration, not chrome ------------------------------------------------
assert(/\.chat-main\s*\{[^}]*isolation:\s*isolate/s.test(layer), 'the chat stage isolates the layer');
assert(/\.chat-backdrop\s*\{[^}]*pointer-events:\s*none/s.test(layer), 'the layer never receives pointer events');
assert(/\.chat-backdrop\s*\{[^}]*z-index:\s*-1/s.test(layer), 'the layer sits behind the conversation');
assert(
  /color-mix\(in srgb, var\(--color-bg-canvas\)/.test(layer),
  'the scrim follows the canvas token, so it follows the theme',
);
assert(!/animation:|transition:/.test(layer), 'the layer does not animate behind text');
assert(/if \(!id\) return null/.test(backdrop), 'no id renders nothing at all (off by default)');

// --- 3. the preference is local, validated, and owned in one place -------------------------
assert(/bb_chat_backdrop/.test(hook), 'the hook owns the namespaced storage key');
assert(/localStorage/.test(hook), 'the preference is stored in this browser, not the chat row');
assert(/isChatBackdropId/.test(hook), 'a stored id is validated against the catalogue');

// --- 4. the shell wires one layer and one picker ------------------------------------------
assert(/useChatBackdrop\(session\.activeChat\?\.chatId\)/.test(chatView), 'ChatView owns the preference for the active chat');
assert(/<ChatBackdrop[\s\S]{0,120}id=\{backdropId\}/.test(chatView), 'ChatView renders exactly the selected backdrop');
assert(/ChatSettingsBackground/.test(chatSettings), 'the settings rail hosts the picker');
assert(/disabled=\{!session\}/.test(chatSettings), 'a not-yet-created chat cannot store a backdrop');
assert(/aria-pressed=/.test(picker), 'the picker exposes its selected state');
assert(/Surprise me/.test(picker), 'the picker has an explicit shuffle, not a timer');

// --- 5. decoration never becomes a provider call ------------------------------------------
for (const [name, source] of [
  ['catalogue', catalog],
  ['hook', hook],
  ['layer', backdrop],
  ['picker', picker],
  ['palette', palette],
]) {
  assert(
    !/callTool\s*\(|generate_image|fetch\s*\(/.test(source),
    `${name} performs no model, image-provider or network call`,
  );
}

if (process.exitCode) {
  console.error('\nchat backdrop verification FAILED');
  process.exit(1);
}
console.log('\nchat backdrop verification passed');
