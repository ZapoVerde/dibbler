// Proves the living-backdrop UI contract: the layer can paint a generated image under the same
// scrim, the hook polls only while enabled, the image is fetched as an authenticated blob, and
// choosing a fixed tint leaves Living mode instead of leaving two backdrops fighting.
//
// Run: node frontend/scripts/verify-chat-theme.mjs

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

const backdrop = read('src/views/chat/ChatBackdrop.tsx');
const layer = read('src/views/chat/ChatBackdrop.css');
const hook = read('src/hooks/useChatTheme.ts');
const picker = read('src/views/chat/ChatSettingsBackground.tsx');
const chatView = read('src/views/ChatView.tsx');
const client = read('src/api/clientChat.ts');

assert(/imageUrl\?: string \| null/.test(backdrop), 'the layer accepts a living-theme image');
assert(/chat-backdrop--image/.test(backdrop), 'the image gets its own layer class');
assert(/backgroundImage: `url\("\$\{imageUrl\}"\)`/.test(backdrop), 'the image is applied as the layer background');
assert(/\.chat-backdrop--image\s*\{[^}]*background-size:\s*cover/s.test(layer), 'the image covers the chat stage');
assert(/\.chat-backdrop--image::before\s*\{[^}]*display:\s*none/s.test(layer), 'the catalog washes are hidden under an image');
assert(/chat-backdrop::after/.test(layer), 'the canvas scrim still sits over the image');

assert(/API\.getChatTheme|getChatTheme/.test(hook), 'the hook reads the theme state');
assert(/getChatThemeImage/.test(hook), 'the hook fetches the image separately');
assert(/URL\.createObjectURL/.test(hook) && /URL\.revokeObjectURL/.test(hook), 'the hook owns and revokes the image object URL');
assert(/if \(!state\?\.enabled\) return/.test(hook), 'polling does not run while Living is off');
assert(/window\.setInterval/.test(hook), 'an enabled theme is polled');
assert(/refreshKey/.test(hook), 'a new message refreshes the state immediately');

assert(/Living backdrop/.test(picker), 'the picker names Living');
assert(/type="checkbox"/.test(picker), 'Living is a real toggle');
assert(/onLivingChange\(false\)/.test(picker), 'choosing a tint leaves Living mode');
assert(/Painting/.test(picker) && /Current:/.test(picker), 'the picker reports painting and ready states');
assert(/theme\.error/.test(picker), 'a worker error is shown in the picker');

assert(/useChatTheme\(session\.activeChat\?\.chatId/.test(chatView), 'ChatView owns the active chat theme');
assert(/imageUrl=\{chatTheme\.state\?\.enabled/.test(chatView), 'the image is painted only while Living is enabled');
assert(/onLivingChange=\{chatTheme\.setEnabled\}/.test(chatView), 'the picker can toggle Living');

assert(/\/theme`/.test(client), 'the client reads and writes the theme route');
assert(/themes\/\$\{encodeURIComponent\(themeId\)\}\/image/.test(client), 'the client reads the image route');
assert(/headers: authHeaders\(apiKey\)/.test(client), 'the image request carries the caller auth headers');

for (const [name, source] of [['hook', hook], ['picker', picker], ['layer', backdrop]]) {
  assert(
    !/generate_image|callTool\s*\(|api\.runware|\/v1\/image/.test(source),
    `${name} does not call a model or image provider itself`,
  );
}

if (process.exitCode) {
  console.error('\nchat theme UI verification FAILED');
  process.exit(1);
}
console.log('\nchat theme UI verification passed');
